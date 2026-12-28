//! 把日志打到控制台，并留下最近几条警告给极光页显示。正式的日志由路线文档 M1-10 做。

use std::sync::Mutex;
use std::time::Instant;

use log::{Level, LevelFilter, Log, Metadata, Record};

static LINES: Mutex<Vec<String>> = Mutex::new(Vec::new());

struct Logger {
    start: Instant,
}

impl Log for Logger {
    fn enabled(&self, metadata: &Metadata) -> bool {
        // 只要自己的，GPUI 的日志很多
        metadata.target().starts_with("cairn")
    }

    fn log(&self, record: &Record) {
        if self.enabled(record.metadata()) {
            let seconds = self.start.elapsed().as_secs_f32();
            let line = format!("{seconds:.1} 秒  {}", record.args());
            println!("[{}] {line}", record.level());
            if record.level() <= Level::Warn {
                LINES.lock().unwrap().push(line);
            }
        }
    }

    fn flush(&self) {}
}

pub fn install() {
    let logger = Logger {
        start: Instant::now(),
    };
    if log::set_boxed_logger(Box::new(logger)).is_ok() {
        log::set_max_level(LevelFilter::Debug);
    }
}

/// 最近的 `count` 条警告，旧的在前
pub fn recent(count: usize) -> Vec<String> {
    let lines = LINES.lock().unwrap();
    lines[lines.len().saturating_sub(count)..].to_vec()
}
