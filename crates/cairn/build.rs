//! 把应用图标编进 cairn.exe。

fn main() {
    println!("cargo:rerun-if-changed=cairn.rc");
    println!("cargo:rerun-if-changed=../../assets/brand/icon.ico");
    embed_resource::compile(
        "cairn.rc",
        embed_resource::ParamsIncludeDirs(["../../assets/brand"]),
    )
    .manifest_required()
    .expect("图标资源编译失败");
}
