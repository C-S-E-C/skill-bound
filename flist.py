"""Curate `flist.txt`: the version name on line 1, then one path or URL per line.

`flist.txt` is the hand-edited source list. `npm run build` turns it into
`flist.json` (with SHA256 hashes) and that generated file is what the bootstrap
loader downloads.

Run this after `npm run build` so the candidates reflect what will actually ship.

    python flist.py
"""

from __future__ import annotations

from pathlib import Path
import tkinter as tk
from tkinter import messagebox
from urllib.parse import urlparse

from easygui import boolbox, enterbox

ROOT = Path(__file__).resolve().parent
# Candidates come from the build output: those paths are the deployed URLs.
DIST = ROOT / "dist"
LIST_FILE = ROOT / "flist.txt"

EXTENSIONS = {
    ".html", ".css", ".js", ".mjs", ".json", ".map",
    ".mp3", ".wav", ".ogg", ".m4a", ".aac",
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".ico",
    ".mp4", ".webm", ".mov", ".mkv",
}
EXCLUDED_PARTS = {".git", "__pycache__", ".DS_Store"}
GENERATED_FILES = {"flist.json"}

# Entries that are not files in dist/ and therefore can never be selected in the
# picker. They are carried through untouched. `/` is the loader's alias for
# index.html and must stay in the list.
SPECIAL_ENTRIES = ("/",)


def source_url(path: Path) -> str:
    return "/" + path.relative_to(DIST).as_posix()


def is_external_url(value: str) -> bool:
    parsed = urlparse(value.strip())
    return parsed.scheme in {"http", "https"} and bool(parsed.netloc)


def candidates() -> list[Path]:
    result: list[Path] = []
    for path in DIST.rglob("*"):
        if not path.is_file() or path.suffix.lower() not in EXTENSIONS:
            continue
        if path.name in GENERATED_FILES:
            continue
        if set(path.relative_to(DIST).parts) & EXCLUDED_PARTS:
            continue
        result.append(path)
    return sorted(result, key=lambda item: source_url(item).lower())


def read_list() -> tuple[str, list[str]]:
    if not LIST_FILE.exists():
        return "", []
    lines = [line.strip() for line in LIST_FILE.read_text(encoding="utf-8").splitlines()]
    lines = [line for line in lines if line and not line.startswith("#")]
    if not lines:
        return "", []
    return lines[0], lines[1:]


def order_paths(paths: list[Path], existing: list[str]) -> list[Path]:
    """Keep the order already in flist.txt, then append anything new."""
    by_source = {source_url(path): path for path in paths}
    kept = [by_source[source] for source in existing if source in by_source]
    seen = set(existing)
    added = sorted(
        (path for path in paths if source_url(path) not in seen),
        key=lambda item: source_url(item).lower(),
    )
    return kept + added


def choose_files(labels: list[str], preselect: list[int]) -> list[str] | None:
    root = tk.Tk()
    root.title("flist.txt — 选择要预缓存的文件")
    root.geometry("980x640")
    root.minsize(720, 420)
    root.columnconfigure(0, weight=1)
    root.rowconfigure(0, weight=1)

    outer = tk.Frame(root, padx=12, pady=12)
    outer.grid(row=0, column=0, sticky="nsew")
    outer.columnconfigure(0, weight=1)
    outer.rowconfigure(0, weight=1)

    list_frame = tk.Frame(outer)
    list_frame.grid(row=0, column=0, sticky="nsew")
    list_frame.columnconfigure(0, weight=1)
    list_frame.rowconfigure(0, weight=1)

    listbox = tk.Listbox(
        list_frame,
        selectmode=tk.MULTIPLE,
        exportselection=False,
        activestyle="dotbox",
        height=24,
    )
    scrollbar = tk.Scrollbar(list_frame, orient="vertical", command=listbox.yview)
    listbox.configure(yscrollcommand=scrollbar.set)
    listbox.grid(row=0, column=0, sticky="nsew")
    scrollbar.grid(row=0, column=1, sticky="ns")

    for label in labels:
        listbox.insert(tk.END, label)
    for index in preselect:
        if 0 <= index < len(labels):
            listbox.selection_set(index)
            listbox.activate(index)
    if preselect:
        listbox.see(preselect[0])

    button_row = tk.Frame(outer, pady=10)
    button_row.grid(row=1, column=0, sticky="ew")
    button_row.columnconfigure(0, weight=1)

    tk.Label(
        button_row,
        text="点击切换选中状态；选中的文件会写进 flist.txt。",
        anchor="w",
    ).grid(row=0, column=0, sticky="w")

    tools = tk.Frame(button_row)
    tools.grid(row=0, column=1, sticky="e")
    tk.Button(tools, text="全选", command=lambda: listbox.selection_set(0, tk.END)).pack(
        side="left", padx=(0, 6)
    )
    tk.Button(tools, text="清空", command=lambda: listbox.selection_clear(0, tk.END)).pack(
        side="left"
    )

    action_row = tk.Frame(outer)
    action_row.grid(row=2, column=0, sticky="ew")

    result: dict[str, list[str] | None] = {"selected": None}

    def finish() -> None:
        result["selected"] = [listbox.get(index) for index in listbox.curselection()]
        root.destroy()

    def cancel() -> None:
        root.destroy()

    tk.Button(action_row, text="确定", width=10, command=finish).pack(side="right", padx=(8, 0))
    tk.Button(action_row, text="取消", width=10, command=cancel).pack(side="right")
    root.protocol("WM_DELETE_WINDOW", cancel)
    root.mainloop()
    return result["selected"]


def main() -> None:
    if not DIST.is_dir():
        messagebox.showerror("flist", f"{DIST} 不存在。\n\n先运行 `npm run build`。")
        return

    name, entries = read_list()
    externals = [entry for entry in entries if is_external_url(entry)]
    special = [entry for entry in entries if not is_external_url(entry) and entry in SPECIAL_ENTRIES]
    locals_ = [
        entry
        for entry in entries
        if not is_external_url(entry) and entry not in SPECIAL_ENTRIES
    ]

    paths = candidates()
    if not paths:
        messagebox.showinfo("flist", "dist 里没有可预缓存的文件。")
        return

    ordered = order_paths(paths, locals_)
    labels = [source_url(path) for path in ordered]
    wanted = set(locals_)
    preselect = [index for index, label in enumerate(labels) if label in wanted]

    selected = choose_files(labels, preselect)
    if selected is None:
        return

    version = enterbox(
        "版本名（flist.txt 第一行）：",
        "版本",
        name or "v1",
    )
    if version is None:
        return
    version = version.strip() or name or "v1"

    dropped = sorted(wanted - set(selected))

    # Dropping an entry is permanent: it will not be preselected next time. Ask
    # before doing it, because a forgotten /maps/*.map only shows up as a broken
    # battle scene much later.
    if dropped:
        listing = "\n".join(dropped[:20])
        if len(dropped) > 20:
            listing += f"\n… 共 {len(dropped)} 个"
        if not boolbox(
            "以下条目将从 flist.txt 中移除，以后不会再被预选：\n\n"
            f"{listing}\n\n确定移除吗？",
            "确认移除",
            ["移除", "取消"],
            default_choice="取消",
            cancel_choice="取消",
        ):
            return

    lines = [version, *special, *selected, *externals]
    LIST_FILE.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")

    message = (
        f"已写入 {LIST_FILE.name}\n"
        f"版本：{version}\n"
        f"文件：{len(selected)} 个\n"
        f"外部链接：{len(externals)} 个\n"
    )
    if special:
        message += f"别名：{' '.join(special)}\n"
    if dropped:
        message += "\n已移出（取消勾选）：\n" + "\n".join(dropped[:12])
        if len(dropped) > 12:
            message += f"\n… 共 {len(dropped)} 个"
        message += "\n"

    message += "\n接着运行 `npm run build` 生成 flist.json。"
    messagebox.showinfo("flist", message)


if __name__ == "__main__":
    main()
