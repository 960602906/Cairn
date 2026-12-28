//! 画面到底有没有按时到屏幕上。只给 `--bench` 用。
//!
//! 极光层自己的计数看的是"提交有没有被堵住"，这里直接问系统"第几次刷新换上了第几张画面"，
//! 用来核对前者准不准。做法和 `prototype/src/present.rs` 相同：GPUI 不给出交换链，
//! 所以把本进程的 `IDXGISwapChain::Present` 包一层，拿到交换链后每 3 毫秒读一次它的统计，
//! 并在每一帧的命令末尾放一个信号，记下显卡真正画完的时刻。

use std::ffi::c_void;
use std::sync::mpsc::{Sender, channel};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use windows::Win32::Foundation::{FILETIME, HMODULE};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
use windows::Win32::Graphics::Direct3D11::{
    D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_FENCE_FLAG_NONE, D3D11_SDK_VERSION, D3D11CreateDevice,
    ID3D11Device5, ID3D11DeviceContext4, ID3D11Fence,
};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_ALPHA_MODE_PREMULTIPLIED, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC,
};
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, DXGI_FRAME_STATISTICS, DXGI_PRESENT, DXGI_SCALING_STRETCH,
    DXGI_SWAP_CHAIN_DESC1, DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL, DXGI_USAGE_RENDER_TARGET_OUTPUT,
    IDXGIFactory2, IDXGISwapChain,
};
use windows::Win32::System::Memory::{PAGE_PROTECTION_FLAGS, PAGE_READWRITE, VirtualProtect};
use windows::Win32::System::SystemInformation::GetSystemTimePreciseAsFileTime;
use windows::Win32::System::Threading::{
    CreateEventW, GetCurrentProcess, GetProcessTimes, INFINITE, WaitForSingleObject,
};
use windows::core::{HRESULT, Interface};

type PresentFn = unsafe extern "system" fn(*mut c_void, u32, DXGI_PRESENT) -> HRESULT;

static ORIGINAL: OnceLock<PresentFn> = OnceLock::new();
static FIRST: OnceLock<Instant> = OnceLock::new();
static LOG: Mutex<Log> = Mutex::new(Log {
    first: 1,
    frames: Vec::new(),
    shown: Vec::new(),
    restart: false,
});

struct Log {
    /// `frames[0]` 的信号值；信号值从 1 开始逐帧加一
    first: u64,
    /// 每一帧提交的时刻，和显卡画完的时刻
    frames: Vec<(Instant, Option<Instant>)>,
    /// 每次换画面一条
    shown: Vec<DXGI_FRAME_STATISTICS>,
    /// 下一张新画面到了，就丢掉它前面的
    restart: bool,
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
            let fence = fence.expect("CreateFence 成功时一定有结果");
            let (waiter, values) = channel::<u64>();
            let watched = fence.clone();
            std::thread::spawn(move || {
                let event = CreateEventW(None, false, false, None).expect("CreateEvent");
                for value in values {
                    if watched.SetEventOnCompletion(value, event).is_err() {
                        return;
                    }
                    WaitForSingleObject(event, INFINITE);
                    let done = Instant::now();
                    let mut log = LOG.lock().unwrap();
                    if let Some(index) = value.checked_sub(log.first)
                        && let Some(frame) = log.frames.get_mut(index as usize)
                    {
                        frame.1 = Some(done);
                    }
                }
            });
            Ok(Self {
                context,
                fence,
                waiter,
            })
        }
    }
}

/// 一直读到进程退出，只记下画面真正换过的那些读数。一次刷新 16.7 毫秒，3 毫秒读一次不会漏
fn watch_screen(swap_chain: IDXGISwapChain) {
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(Duration::from_millis(3));
            let mut statistics = DXGI_FRAME_STATISTICS::default();
            let read = unsafe { swap_chain.GetFrameStatistics(&mut statistics) };
            let mut log = LOG.lock().unwrap();
            if read.is_err() {
                // 刚开始呈现时会报一次"统计不连续"，之后的读数才算数
                log.shown.clear();
                continue;
            }
            let last = log.shown.last().map(|shown| shown.PresentRefreshCount);
            if last != Some(statistics.PresentRefreshCount) {
                if std::mem::take(&mut log.restart) {
                    log.shown.clear();
                }
                log.shown.push(statistics);
            }
        }
    });
}

thread_local! {
    static SIGNAL: OnceLock<windows::core::Result<GpuSignal>> = const { OnceLock::new() };
}

unsafe extern "system" fn present(this: *mut c_void, sync: u32, flags: DXGI_PRESENT) -> HRESULT {
    unsafe {
        let swap_chain = IDXGISwapChain::from_raw_borrowed(&this).expect("交换链");
        FIRST.get_or_init(Instant::now);
        let value = {
            let mut log = LOG.lock().unwrap();
            log.frames.push((Instant::now(), None));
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
        ORIGINAL.get().expect("已经装好")(this, sync, flags)
    }
}

/// 同一种交换链共用一张函数表，所以建一条用不到的交换链，改掉表里的 `Present` 即可
pub fn install() {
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
                &device.expect("设备"),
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
        ORIGINAL.set(*slot).expect("只装一次");
        let mut protection = PAGE_PROTECTION_FLAGS::default();
        let size = size_of::<PresentFn>();
        VirtualProtect(slot.cast(), size, PAGE_READWRITE, &mut protection).expect("解除写保护");
        slot.write(present);
        VirtualProtect(slot.cast(), size, protection, &mut protection).expect("恢复写保护");
    }
}

/// 一段时间里屏幕上的实际情况
#[derive(Debug, Default)]
pub struct Shown {
    /// 屏幕刷新了几次
    pub refreshes: u32,
    /// 其中几次没有换上新画面
    pub missed: u32,
    /// 最长连续几次没换
    pub longest: u32,
    /// 每一帧从提交到显卡画完，毫秒
    pub gpu: Vec<f64>,
}

/// 从进程创建到第一次提交画面
pub fn first_frame() -> Option<Duration> {
    let submitted = *FIRST.get()?;
    let [mut created, mut exited, mut kernel, mut user] = [FILETIME::default(); 4];
    let now = unsafe {
        GetProcessTimes(
            GetCurrentProcess(),
            &mut created,
            &mut exited,
            &mut kernel,
            &mut user,
        )
        .ok()?;
        GetSystemTimePreciseAsFileTime()
    };
    let ticks = |time: FILETIME| (time.dwHighDateTime as u64) << 32 | time.dwLowDateTime as u64;
    let age = Duration::from_nanos((ticks(now) - ticks(created)) * 100);
    Some(age.saturating_sub(submitted.elapsed()))
}

/// 从下一张新画面记起。静置之后用它，不然静置时空着的刷新会算成漏掉的
pub fn restart() {
    LOG.lock().unwrap().restart = true;
}

/// 取走到目前为止的记录。最后一次换画面留给下一段当起点
pub fn take() -> Shown {
    let mut log = LOG.lock().unwrap();
    log.first += log.frames.len() as u64;
    let gaps: Vec<u32> = log
        .shown
        .windows(2)
        .map(|pair| pair[1].PresentRefreshCount - pair[0].PresentRefreshCount)
        .collect();
    let keep = log.shown.len().saturating_sub(1);
    log.shown.drain(..keep);
    let frames = std::mem::take(&mut log.frames);
    let refreshes: u32 = gaps.iter().sum();
    Shown {
        refreshes,
        missed: refreshes - gaps.len() as u32,
        longest: gaps.iter().max().map_or(0, |gap| gap - 1),
        gpu: frames
            .iter()
            .filter_map(|(submitted, done)| {
                Some(done.as_ref()?.duration_since(*submitted).as_secs_f64() * 1000.)
            })
            .collect(),
    }
}
