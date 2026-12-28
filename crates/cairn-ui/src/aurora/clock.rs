//! 向系统问显卡的两件事：现在的核心频率，和本程序一共让它忙了多久。
//!
//! 空闲时驱动会把频率降得很低，同样的画面要多花几倍时间，所以判断"画不动"之前要先看它。
//! 用的是任务管理器同一套系统接口，不需要管理员权限，也不加载厂商的库。

use std::time::Duration;

use windows::Wdk::Graphics::Direct3D::{
    D3DKMT_CLOSEADAPTER, D3DKMT_NODE_PERFDATA, D3DKMT_OPENADAPTERFROMLUID, D3DKMT_QUERYADAPTERINFO,
    D3DKMT_QUERYSTATISTICS, D3DKMT_QUERYSTATISTICS_PROCESS_NODE, D3DKMTCloseAdapter,
    D3DKMTOpenAdapterFromLuid, D3DKMTQueryAdapterInfo, D3DKMTQueryStatistics,
    KMTQAITYPE_NODEPERFDATA,
};
use windows::Win32::Foundation::LUID;
use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1};
use windows::Win32::System::Threading::GetCurrentProcess;

/// 某一刻的频率
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Clock {
    pub mhz: u32,
    /// 能升到的最高值
    pub max: u32,
}

impl Clock {
    /// 是最高值的几分之几
    pub fn ratio(self) -> f32 {
        self.mhz as f32 / self.max as f32
    }

    /// 频率升上来了没有。参考机稳定运行时在最高值的 81% 以上，空闲时 15%
    pub fn is_awake(self) -> bool {
        const AWAKE: f32 = 0.60;
        self.ratio() >= AWAKE
    }
}

/// 打开着的显卡，用完自动关上
pub struct Gpu {
    adapter: u32,
    luid: LUID,
}

impl Gpu {
    /// 按名字找到画这个窗口的显卡。有两块显卡的电脑上，不能随便拿一块来看
    pub fn open(name: &str) -> Option<Self> {
        // 安全性：只调用系统接口，传进去的结构都是这里的局部变量
        unsafe {
            let factory: IDXGIFactory1 = CreateDXGIFactory1().ok()?;
            let luid = (0..)
                .map_while(|index| factory.EnumAdapters1(index).ok())
                .filter_map(|adapter| adapter.GetDesc1().ok())
                .find(|desc| {
                    let description = String::from_utf16_lossy(&desc.Description);
                    description.trim_end_matches('\0') == name
                })?
                .AdapterLuid;
            let mut adapter = D3DKMT_OPENADAPTERFROMLUID {
                AdapterLuid: luid,
                ..Default::default()
            };
            D3DKMTOpenAdapterFromLuid(&mut adapter).ok().ok()?;
            Some(Self {
                adapter: adapter.hAdapter,
                luid,
            })
        }
    }

    /// 本程序从启动到现在让显卡忙了多久。前后两次相减，就是这中间画画面用的时间
    pub fn busy(&self) -> Option<Duration> {
        let mut query = D3DKMT_QUERYSTATISTICS {
            Type: D3DKMT_QUERYSTATISTICS_PROCESS_NODE,
            AdapterLuid: self.luid,
            // 安全性：返回的是代表本进程的固定值，不用关
            hProcess: unsafe { GetCurrentProcess() },
            ..Default::default()
        };
        // 0 号引擎是画图用的那一个
        query.Anonymous.QueryProcessNode.NodeId = 0;
        // 安全性：结构是这里的局部变量；成功时系统填的就是下面读的这一项
        let ticks = unsafe {
            D3DKMTQueryStatistics(&query).ok().ok()?;
            query.QueryResult.ProcessNodeInformation.RunningTime
        };
        // 单位是 100 纳秒
        u64::try_from(ticks)
            .ok()
            .map(|ticks| Duration::from_nanos(ticks * 100))
    }

    /// 读不到时是 `None`：有的驱动不报
    pub fn clock(&self) -> Option<Clock> {
        let mut node = D3DKMT_NODE_PERFDATA::default();
        let mut query = D3DKMT_QUERYADAPTERINFO {
            hAdapter: self.adapter,
            Type: KMTQAITYPE_NODEPERFDATA,
            pPrivateDriverData: (&raw mut node).cast(),
            PrivateDriverDataSize: size_of::<D3DKMT_NODE_PERFDATA>() as u32,
        };
        // 安全性：指针指向上面的局部变量，大小也是它的大小
        unsafe { D3DKMTQueryAdapterInfo(&mut query).ok().ok()? };
        let mhz = |hertz: u64| (hertz / 1_000_000) as u32;
        let clock = Clock {
            mhz: mhz(node.Frequency),
            max: mhz(node.MaxFrequency),
        };
        (clock.mhz > 0 && clock.max > 0).then_some(clock)
    }
}

impl Drop for Gpu {
    fn drop(&mut self) {
        let adapter = D3DKMT_CLOSEADAPTER {
            hAdapter: self.adapter,
        };
        // 安全性：句柄是 `open` 打开的，只关这一次
        let _ = unsafe { D3DKMTCloseAdapter(&adapter) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 云端没有显卡，名字找不到时要安静地返回空
    #[test]
    fn an_unknown_gpu_has_no_clock() {
        assert!(Gpu::open("没有这块显卡").is_none());
    }
}
