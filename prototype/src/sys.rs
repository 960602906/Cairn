//! 直接向 Windows 要数字：进程年龄、CPU 时间、内存、显卡与显示器、输入法窗口位置。

use std::time::Duration;

use serde_json::{Value, json};
use std::collections::HashMap;

use windows::Win32::{
    Foundation::{CloseHandle, FILETIME, HLOCAL, HWND, LocalFree},
    Graphics::{
        Dxgi::{CreateDXGIFactory1, IDXGIFactory1},
        Gdi::{DEVMODEW, ENUM_CURRENT_SETTINGS, EnumDisplaySettingsW},
    },
    System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First, Thread32Next,
        },
        Performance::{
            PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY,
            PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData,
            PdhGetFormattedCounterArrayW, PdhOpenQueryW,
        },
        ProcessStatus::{
            K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
        },
        SystemInformation::GetSystemTimePreciseAsFileTime,
        Threading::{
            GetCurrentProcess, GetProcessTimes, GetThreadDescription, OpenThread,
            THREAD_QUERY_LIMITED_INFORMATION,
        },
        WindowsProgramming::QueryThreadCycleTime,
    },
    UI::{
        Input::Ime::{CANDIDATEFORM, ImmGetCandidateWindow, ImmGetContext, ImmReleaseContext},
        WindowsAndMessaging::{
            GetSystemMetrics, PostMessageW, SM_REMOTESESSION, WM_IME_STARTCOMPOSITION,
        },
    },
};
use windows::core::{PCWSTR, w};

fn ticks(time: FILETIME) -> u64 {
    ((time.dwHighDateTime as u64) << 32) | time.dwLowDateTime as u64
}

/// (进程已存在多久, 累计 CPU 时间)
pub fn process_times() -> (Duration, Duration) {
    let [mut created, mut exited, mut kernel, mut user] = [FILETIME::default(); 4];
    unsafe {
        GetProcessTimes(
            GetCurrentProcess(),
            &mut created,
            &mut exited,
            &mut kernel,
            &mut user,
        )
        .expect("GetProcessTimes");
        let now = ticks(GetSystemTimePreciseAsFileTime());
        (
            Duration::from_nanos(now.saturating_sub(ticks(created)) * 100),
            Duration::from_nanos((ticks(kernel) + ticks(user)) * 100),
        )
    }
}

/// 本进程每个线程至今用掉的处理器周期（线程号 → 名字、周期数），以及此刻的时间戳计数。
/// 周期数不受系统计时粒度影响；两次相减再除以时间戳计数之差，就是占单核的比例。
pub fn thread_cycles() -> (HashMap<u32, (String, u64)>, u64) {
    let mut threads = HashMap::new();
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0).expect("thread snapshot");
        let mut entry = THREADENTRY32 {
            dwSize: size_of::<THREADENTRY32>() as u32,
            ..Default::default()
        };
        let mut more = Thread32First(snapshot, &mut entry).is_ok();
        while more {
            if entry.th32OwnerProcessID == std::process::id()
                && let Ok(thread) =
                    OpenThread(THREAD_QUERY_LIMITED_INFORMATION, false, entry.th32ThreadID)
            {
                let mut name = String::new();
                if let Ok(text) = GetThreadDescription(thread) {
                    name = text.to_string().unwrap_or_default();
                    LocalFree(Some(HLOCAL(text.0.cast())));
                }
                let mut cycles = 0;
                if QueryThreadCycleTime(thread, &mut cycles).is_ok() {
                    threads.insert(entry.th32ThreadID, (name, cycles));
                }
                let _ = CloseHandle(thread);
            }
            more = Thread32Next(snapshot, &mut entry).is_ok();
        }
        let _ = CloseHandle(snapshot);
        (threads, std::arch::x86_64::_rdtsc())
    }
}

pub fn memory() -> Value {
    let mut counters = PROCESS_MEMORY_COUNTERS_EX::default();
    unsafe {
        K32GetProcessMemoryInfo(
            GetCurrentProcess(),
            &mut counters as *mut _ as *mut PROCESS_MEMORY_COUNTERS,
            size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32,
        )
        .expect("GetProcessMemoryInfo");
    }
    let mib = |bytes: usize| (bytes as f64 / 1_048_576.0 * 10.0).round() / 10.0;
    json!({
        "working_set_mib": mib(counters.WorkingSetSize),
        "private_mib": mib(counters.PrivateUsage),
        "peak_working_set_mib": mib(counters.PeakWorkingSetSize),
    })
}

fn wide_to_string(text: &[u16]) -> String {
    let end = text.iter().position(|c| *c == 0).unwrap_or(text.len());
    String::from_utf16_lossy(&text[..end])
}

/// 每个显示适配器以及挂在它上面的显示器；没有显示器的适配器 outputs 为空。
pub fn display_environment() -> Value {
    let mut adapters = Vec::new();
    unsafe {
        let factory: IDXGIFactory1 = CreateDXGIFactory1().expect("CreateDXGIFactory1");
        for index in 0.. {
            let Ok(adapter) = factory.EnumAdapters1(index) else {
                break;
            };
            let description = adapter.GetDesc1().expect("GetDesc1");
            let mut outputs = Vec::new();
            for output_index in 0.. {
                let Ok(output) = adapter.EnumOutputs(output_index) else {
                    break;
                };
                let output = output.GetDesc().expect("output GetDesc");
                let mut mode = DEVMODEW {
                    dmSize: size_of::<DEVMODEW>() as u16,
                    ..Default::default()
                };
                let known = EnumDisplaySettingsW(
                    PCWSTR(output.DeviceName.as_ptr()),
                    ENUM_CURRENT_SETTINGS,
                    &mut mode,
                )
                .as_bool();
                outputs.push(json!({
                    "device": wide_to_string(&output.DeviceName),
                    "mode_known": known,
                    "width": mode.dmPelsWidth,
                    "height": mode.dmPelsHeight,
                    "refresh_hz": mode.dmDisplayFrequency,
                }));
            }
            adapters.push(json!({
                "name": wide_to_string(&description.Description),
                "dedicated_video_mib": description.DedicatedVideoMemory / 1_048_576,
                "outputs": outputs,
            }));
        }
        json!({
            "remote_session": GetSystemMetrics(SM_REMOTESESSION) != 0,
            "adapters": adapters,
        })
    }
}

/// 让 GPUI 走一遍真实的 WM_IME_STARTCOMPOSITION 处理；它会把候选窗位置写进输入法上下文。
pub fn post_start_composition(hwnd: isize) {
    unsafe {
        PostMessageW(
            Some(HWND(hwnd as _)),
            WM_IME_STARTCOMPOSITION,
            Default::default(),
            Default::default(),
        )
        .expect("PostMessage");
    }
}

/// 读回输入法上下文里的候选窗位置（客户区物理像素）。
pub fn candidate_position(hwnd: isize) -> Option<(i32, i32)> {
    unsafe {
        let hwnd = HWND(hwnd as _);
        let context = ImmGetContext(hwnd);
        if context.is_invalid() {
            return None;
        }
        let mut form = CANDIDATEFORM::default();
        let found = ImmGetCandidateWindow(context, 0, &mut form).as_bool();
        let _ = ImmReleaseContext(hwnd, context);
        found.then_some((form.ptCurrentPos.x, form.ptCurrentPos.y))
    }
}

/// 系统性能计数器里的显卡占用。每次 [`Self::sample`] 返回自上次调用以来的平均值。
pub struct GpuMeter {
    query: PDH_HQUERY,
    counter: PDH_HCOUNTER,
}

impl GpuMeter {
    pub fn new() -> Self {
        let mut query = PDH_HQUERY::default();
        let mut counter = PDH_HCOUNTER::default();
        unsafe {
            assert_eq!(PdhOpenQueryW(PCWSTR::null(), 0, &mut query), 0);
            assert_eq!(
                PdhAddEnglishCounterW(
                    query,
                    w!("\\GPU Engine(*engtype_3D)\\Utilization Percentage"),
                    0,
                    &mut counter,
                ),
                0
            );
            PdhCollectQueryData(query);
        }
        Self { query, counter }
    }

    /// 本进程与全机的 3D 引擎占用百分比；计数器暂时没有数据时为 null。
    pub fn sample(&mut self) -> Value {
        unsafe {
            let (mut bytes, mut count) = (0, 0);
            PdhCollectQueryData(self.query);
            PdhGetFormattedCounterArrayW(
                self.counter,
                PDH_FMT_DOUBLE,
                &mut bytes,
                &mut count,
                None,
            );
            if bytes == 0 {
                return Value::Null;
            }
            // 缓冲区里先是定长条目，后面跟着它们引用的名字，所以按条目对齐分配
            let item = size_of::<PDH_FMT_COUNTERVALUE_ITEM_W>();
            let mut items =
                vec![PDH_FMT_COUNTERVALUE_ITEM_W::default(); (bytes as usize).div_ceil(item)];
            if PdhGetFormattedCounterArrayW(
                self.counter,
                PDH_FMT_DOUBLE,
                &mut bytes,
                &mut count,
                Some(items.as_mut_ptr()),
            ) != 0
            {
                return Value::Null;
            }
            let mut by_process: HashMap<String, f64> = HashMap::new();
            for entry in &items[..count as usize] {
                let name = entry.szName.to_string().unwrap_or_default();
                let pid = name.split('_').nth(1).unwrap_or_default().to_string();
                *by_process.entry(pid).or_default() += entry.FmtValue.Anonymous.doubleValue;
            }
            let round = |value: f64| (value * 10.).round() / 10.;
            let own = by_process.get(&std::process::id().to_string());
            json!({
                "this_process_percent": round(own.copied().unwrap_or(0.)),
                "whole_machine_percent": round(by_process.values().sum()),
            })
        }
    }
}

impl Drop for GpuMeter {
    fn drop(&mut self) {
        unsafe {
            PdhCloseQuery(self.query);
        }
    }
}
