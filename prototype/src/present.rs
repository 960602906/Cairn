//! 画面到底有没有按时到屏幕上。
//!
//! GPUI 不暴露交换链，系统级的帧事件跟踪又要管理员权限，所以只在基准里把本进程的
//! `IDXGISwapChain::Present` 包一层，每帧多做两件事：
//! - 提交前在显卡命令队列末尾放一个信号，由等待线程记下显卡真正画完的时刻；
//! - 记下当时显卡核心的频率：空闲时驱动会降频，同样的画面要多花几倍时间；
//! - 另有一个线程每 3ms 读一次交换链自己的统计：最近换上屏幕的是第几次提交、
//!   在第几次屏幕刷新时换上的。一次刷新 16.7ms，读得比它勤，就不会漏掉任何一次换画面。

use std::{
    collections::BTreeMap,
    ffi::c_void,
    sync::{
        Mutex, OnceLock,
        atomic::{AtomicU64, Ordering},
        mpsc::{Sender, channel},
    },
    time::{Duration, Instant},
};

use serde_json::{Value, json};
use windows::{
    Wdk::Graphics::Direct3D::{
        D3DKMT_NODE_PERFDATA, D3DKMT_OPENADAPTERFROMGDIDISPLAYNAME, D3DKMT_QUERYADAPTERINFO,
        D3DKMTOpenAdapterFromGdiDisplayName, D3DKMTQueryAdapterInfo, KMTQAITYPE_NODEPERFDATA,
    },
    Win32::{
        Foundation::{CloseHandle, HMODULE},
        Graphics::{
            Direct3D::D3D_DRIVER_TYPE_HARDWARE,
            Direct3D11::{
                D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_FENCE_FLAG_NONE, D3D11_SDK_VERSION,
                D3D11CreateDevice, ID3D11Device5, ID3D11DeviceContext4, ID3D11Fence,
            },
            Dxgi::{
                Common::{
                    DXGI_ALPHA_MODE_PREMULTIPLIED, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC,
                },
                CreateDXGIFactory1, DXGI_FRAME_STATISTICS, DXGI_PRESENT, DXGI_SCALING_STRETCH,
                DXGI_SWAP_CHAIN_DESC1, DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL,
                DXGI_USAGE_RENDER_TARGET_OUTPUT, IDXGIFactory2, IDXGISwapChain,
            },
        },
        System::{
            Memory::{PAGE_PROTECTION_FLAGS, PAGE_READWRITE, VirtualProtect},
            Performance::QueryPerformanceFrequency,
            Threading::{CreateEventW, INFINITE, WaitForSingleObject},
        },
    },
    core::{HRESULT, Interface},
};

use crate::bench::{ms, round, stats};

type PresentFn = unsafe extern "system" fn(*mut c_void, u32, DXGI_PRESENT) -> HRESULT;

/// 显卡核心频率（MHz），读不到为 0
static CLOCK: AtomicU64 = AtomicU64::new(0);
static ORIGINAL: OnceLock<PresentFn> = OnceLock::new();
static LOG: Mutex<Log> = Mutex::new(Log {
    first: 1,
    frames: Vec::new(),
    shown: Vec::new(),
    forgotten: 0,
    error: None,
});

struct Log {
    /// `frames[0]` 的信号值；信号值从 1 开始逐帧加一
    first: u64,
    frames: Vec<Frame>,
    /// 每次换画面一条
    shown: Vec<DXGI_FRAME_STATISTICS>,
    /// 这一次换画面已被 [`forget_shown`] 丢弃，之后还会反复读到它
    forgotten: u32,
    error: Option<String>,
}

pub struct Frame {
    pub submitted: Instant,
    pub gpu_done: Option<Instant>,
    clock: u64,
}

struct GpuSignal {
    context: ID3D11DeviceContext4,
    fence: ID3D11Fence,
    waiter: Sender<u64>,
}

impl GpuSignal {
    fn new(swap_chain: &IDXGISwapChain) -> windows::core::Result<Self> {
        unsafe {
            let device: ID3D11Device5 = swap_chain.GetDevice()?;
            let context = device.GetImmediateContext()?.cast()?;
            let mut fence: Option<ID3D11Fence> = None;
            device.CreateFence(0, D3D11_FENCE_FLAG_NONE, &mut fence)?;
            let fence = fence.expect("CreateFence succeeded");
            let (waiter, values) = channel::<u64>();
            let watched = fence.clone();
            std::thread::spawn(move || {
                let event = CreateEventW(None, false, false, None).expect("CreateEvent");
                for value in values {
                    watched
                        .SetEventOnCompletion(value, event)
                        .expect("SetEventOnCompletion");
                    WaitForSingleObject(event, INFINITE);
                    let done = Instant::now();
                    let mut log = LOG.lock().unwrap();
                    if let Some(index) = value.checked_sub(log.first)
                        && let Some(frame) = log.frames.get_mut(index as usize)
                    {
                        frame.gpu_done = Some(done);
                    }
                }
                let _ = CloseHandle(event);
            });
            Ok(Self {
                context,
                fence,
                waiter,
            })
        }
    }
}

/// 每 50ms 读一次主显示器所在显卡的核心频率。
fn watch_clock() {
    std::thread::spawn(|| unsafe {
        let mut adapter = D3DKMT_OPENADAPTERFROMGDIDISPLAYNAME::default();
        for (slot, unit) in adapter
            .DeviceName
            .iter_mut()
            .zip(r"\\.\DISPLAY1".encode_utf16())
        {
            *slot = unit;
        }
        if D3DKMTOpenAdapterFromGdiDisplayName(&mut adapter).is_err() {
            return;
        }
        loop {
            let mut node = D3DKMT_NODE_PERFDATA::default();
            let mut query = D3DKMT_QUERYADAPTERINFO {
                hAdapter: adapter.hAdapter,
                Type: KMTQAITYPE_NODEPERFDATA,
                pPrivateDriverData: (&raw mut node).cast(),
                PrivateDriverDataSize: size_of::<D3DKMT_NODE_PERFDATA>() as u32,
            };
            if D3DKMTQueryAdapterInfo(&mut query).is_ok() {
                CLOCK.store(node.Frequency / 1_000_000, Ordering::Relaxed);
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    });
}

/// 一直读到进程退出；只记下画面真正换过的那些读数。
fn watch_screen(swap_chain: IDXGISwapChain) {
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(Duration::from_millis(3));
            let mut statistics = DXGI_FRAME_STATISTICS::default();
            let read = unsafe { swap_chain.GetFrameStatistics(&mut statistics) };
            let mut log = LOG.lock().unwrap();
            match read {
                Ok(()) => {
                    let last = log.shown.last().map(|shown| shown.PresentRefreshCount);
                    if statistics.PresentRefreshCount > log.forgotten
                        && last != Some(statistics.PresentRefreshCount)
                    {
                        log.shown.push(statistics);
                    }
                }
                // 刚开始呈现时会报一次"统计不连续"，之后的读数才算数
                Err(error) => {
                    log.error = Some(error.to_string());
                    log.shown.clear();
                }
            }
        }
    });
}

thread_local! {
    static SIGNAL: OnceLock<windows::core::Result<GpuSignal>> = const { OnceLock::new() };
}

unsafe extern "system" fn present(this: *mut c_void, sync: u32, flags: DXGI_PRESENT) -> HRESULT {
    unsafe {
        let swap_chain = IDXGISwapChain::from_raw_borrowed(&this).expect("swap chain");
        let value = {
            let mut log = LOG.lock().unwrap();
            log.frames.push(Frame {
                submitted: Instant::now(),
                gpu_done: None,
                clock: CLOCK.load(Ordering::Relaxed),
            });
            log.first + log.frames.len() as u64 - 1
        };
        SIGNAL.with(|signal| {
            let signal = signal.get_or_init(|| {
                watch_screen(swap_chain.clone());
                GpuSignal::new(swap_chain)
            });
            if let Ok(signal) = signal
                && signal.context.Signal(&signal.fence, value).is_ok()
            {
                let _ = signal.waiter.send(value);
            }
        });
        ORIGINAL.get().expect("installed")(this, sync, flags)
    }
}

/// 同一种交换链共用一张函数表，所以建一条用不到的交换链，改掉表里的 `Present` 即可。
pub fn install() {
    watch_clock();
    unsafe {
        let mut device = None;
        D3D11CreateDevice(
            None,
            D3D_DRIVER_TYPE_HARDWARE,
            HMODULE::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            None,
        )
        .expect("D3D11CreateDevice");
        let factory: IDXGIFactory2 = CreateDXGIFactory1().expect("CreateDXGIFactory1");
        let swap_chain = factory
            .CreateSwapChainForComposition(
                &device.expect("device"),
                &DXGI_SWAP_CHAIN_DESC1 {
                    Width: 8,
                    Height: 8,
                    Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                    SampleDesc: DXGI_SAMPLE_DESC {
                        Count: 1,
                        Quality: 0,
                    },
                    BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT,
                    BufferCount: 2,
                    Scaling: DXGI_SCALING_STRETCH,
                    SwapEffect: DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL,
                    AlphaMode: DXGI_ALPHA_MODE_PREMULTIPLIED,
                    ..Default::default()
                },
                None,
            )
            .expect("CreateSwapChainForComposition");
        let slot = &raw const Interface::vtable(&swap_chain).base__.Present as *mut PresentFn;
        ORIGINAL.set(*slot).expect("installed once");
        let mut protection = PAGE_PROTECTION_FLAGS::default();
        let size = size_of::<PresentFn>();
        VirtualProtect(slot.cast(), size, PAGE_READWRITE, &mut protection).expect("unprotect");
        slot.write(present);
        VirtualProtect(slot.cast(), size, protection, &mut protection).expect("protect");
    }
}

pub struct Taken {
    frames: Vec<Frame>,
    shown: Vec<DXGI_FRAME_STATISTICS>,
    error: Option<String>,
}

/// 取走到目前为止的记录。
pub fn take() -> Taken {
    let mut log = LOG.lock().unwrap();
    log.first += log.frames.len() as u64;
    // 最后一条留给下一段当起点
    let shown = log.shown.clone();
    log.shown.drain(..shown.len().saturating_sub(1));
    Taken {
        frames: std::mem::take(&mut log.frames),
        shown,
        error: log.error.take(),
    }
}

pub fn forget_shown() {
    let mut log = LOG.lock().unwrap();
    if let Some(last) = log.shown.pop() {
        log.forgotten = last.PresentRefreshCount;
    }
    log.shown.clear();
}

/// `signals`：每一帧（提交开始时刻, 这一帧对应的垂直同步信号时刻）。
pub fn summarize(taken: &Taken, signals: &[(Instant, Instant)]) -> Value {
    let Taken {
        frames,
        shown,
        error,
    } = taken;
    let gpu = frames
        .iter()
        .filter_map(|frame| Some(ms(frame.gpu_done?.duration_since(frame.submitted))));
    let signal_to_gpu_done = signals.iter().filter_map(|(start, signal)| {
        let frame = frames.iter().find(|frame| frame.submitted >= *start)?;
        Some(ms(frame.gpu_done?.duration_since(*signal)))
    });

    let mut screen = Value::Null;
    if let (Some(first), Some(last)) = (shown.first(), shown.last())
        && last.SyncRefreshCount > first.SyncRefreshCount
    {
        let mut frequency = 0;
        unsafe { QueryPerformanceFrequency(&mut frequency).expect("QPC") };
        let refresh_ms = (last.SyncQPCTime - first.SyncQPCTime) as f64 / frequency as f64 * 1000.
            / (last.SyncRefreshCount - first.SyncRefreshCount) as f64;
        // 相邻两次换画面隔了几次刷新：1 是按时，多出来的都是停在旧画面上的刷新
        let gaps: Vec<u32> = shown
            .windows(2)
            .map(|pair| pair[1].PresentRefreshCount - pair[0].PresentRefreshCount)
            .collect();
        let refreshes: u32 = gaps.iter().sum();
        let presented = last.PresentCount - first.PresentCount;
        screen = json!({
            "refresh_ms": round(refresh_ms),
            "refreshes": refreshes,
            "interval_ms": stats(gaps.iter().map(|gap| *gap as f64 * refresh_ms).collect()),
            "missed_refreshes": refreshes - gaps.len() as u32,
            "longest_miss_refreshes": gaps.iter().max().map_or(0, |gap| gap - 1),
            // 提交了但还没上屏就被下一帧盖掉
            "frames_never_shown": presented.saturating_sub(gaps.len() as u32),
        });
    }
    let mut by_clock: BTreeMap<u64, Vec<f64>> = BTreeMap::new();
    for frame in frames {
        if let Some(done) = frame.gpu_done {
            by_clock
                .entry(frame.clock)
                .or_default()
                .push(ms(done.duration_since(frame.submitted)));
        }
    }
    json!({
        "gpu_done_by_clock": by_clock
            .into_iter()
            .map(|(mhz, times)| json!({ "core_mhz": mhz, "submit_to_gpu_done_ms": stats(times) }))
            .collect::<Vec<_>>(),
        "presents": frames.len(),
        "submit_to_gpu_done_ms": stats(gpu.collect()),
        "signal_to_gpu_done_ms": stats(signal_to_gpu_done.collect()),
        "screen": screen,
        "statistics_error": error,
    })
}
