// Windows 下不显示控制台窗口
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    fenghe_desktop_lib::run()
}
