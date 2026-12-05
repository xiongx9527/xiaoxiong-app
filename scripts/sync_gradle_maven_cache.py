#!/usr/bin/env python3
"""
把 Gradle 的模块缓存同步到 Maven 本地仓库，让两边复用同一份依赖文件。

布局转换：
  Gradle: ~/.gradle/caches/modules-2/files-2.1/<group>/<artifact>/<version>/<sha1>/<file>
  Maven:  ~/.m2/repository/<group 的 . 换成 />/<artifact>/<version>/<file>

用硬链接避免重复占磁盘；跨文件系统自动回退复制。
Gradle 缓存只读，目标已存在时默认跳过（不覆盖 Maven 侧已有文件），--force 才覆盖。

用法：
  python3 scripts/sync_gradle_maven_cache.py --dry-run    # 只统计不写入
  python3 scripts/sync_gradle_maven_cache.py              # 增量同步
  python3 scripts/sync_gradle_maven_cache.py --dedupe     # 已存在且内容一致时，把 Gradle 侧换成硬链接去重
  python3 scripts/sync_gradle_maven_cache.py --force      # 用 Gradle 缓存覆盖目标
"""
from __future__ import annotations

import argparse
import hashlib
import os
import re
import shutil
import sys
from pathlib import Path

DEFAULT_GRADLE_CACHE = Path.home() / ".gradle/caches/modules-2/files-2.1"
DEFAULT_MAVEN_REPO = Path.home() / ".m2/repository"


def place(src: Path, dst: Path, force: bool, dry_run: bool) -> str:
    """把 src 放到 dst，返回 linked / copied / skipped / error:<msg>"""
    if dst.exists():
        if not force:
            return "skipped"
        try:
            if dst.is_dir():
                shutil.rmtree(dst)
            else:
                dst.unlink()
        except OSError as e:
            return f"error:{e}"
    if dry_run:
        return "linked"
    dst.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.link(src, dst)
        return "linked"
    except OSError:
        # 跨文件系统或不支持硬链接时回退复制
        try:
            shutil.copy2(src, dst)
            return "copied"
        except OSError as e:
            return f"error:{e}"


def dedupe(src: Path, dst: Path, dry_run: bool) -> str:
    """目标已存在时，若两边内容一致，把 Gradle 侧文件原子替换为指向 Maven 侧的硬链接。

    Gradle 缓存的 sha1 目录名即文件内容哈希，用它校验，避免把不同内容的文件链到一起。
    """
    if not src.is_file() or not dst.is_file():
        return "skipped"
    expected = src.parent.name
    if not re.fullmatch(r"[0-9a-f]{40}", expected):
        return "skipped"  # 非 sha1 目录，保守跳过
    try:
        actual = hashlib.sha1(dst.read_bytes()).hexdigest()
    except OSError:
        return "skipped"
    if actual != expected:
        return "mismatch"
    if dry_run:
        return "deduped"
    try:
        tmp = src.with_name(src.name + ".dedupe-tmp")
        os.link(dst, tmp)
        os.replace(tmp, src)  # 原子替换，构建读取时不会看到路径消失
        return "deduped"
    except OSError as e:
        return f"error:{e}"


def main() -> int:
    ap = argparse.ArgumentParser(description="Sync Gradle module cache into Maven local repository")
    ap.add_argument("--gradle-cache", type=Path, default=DEFAULT_GRADLE_CACHE)
    ap.add_argument("--maven-repo", type=Path, default=DEFAULT_MAVEN_REPO)
    ap.add_argument("--dry-run", action="store_true", help="只统计不写入")
    ap.add_argument("--force", action="store_true", help="覆盖目标已存在的文件")
    ap.add_argument("--dedupe", action="store_true", help="已存在且内容一致时把 Gradle 侧换成硬链接去重")
    args = ap.parse_args()

    src_root = args.gradle_cache.expanduser()
    dst_root = args.maven_repo.expanduser()
    if not src_root.is_dir():
        print(f"Gradle 缓存目录不存在：{src_root}", file=sys.stderr)
        return 1

    stats = {"linked": 0, "copied": 0, "skipped": 0, "deduped": 0, "mismatch": 0, "error": 0}
    errors: list[str] = []

    for group_dir in src_root.iterdir():
        if not group_dir.is_dir():
            continue
        for artifact_dir in group_dir.iterdir():
            if not artifact_dir.is_dir():
                continue
            for version_dir in artifact_dir.iterdir():
                if not version_dir.is_dir():
                    continue
                for sha_dir in version_dir.iterdir():
                    if not sha_dir.is_dir():
                        continue
                    for src in sha_dir.iterdir():
                        if not src.is_file():
                            continue
                        dst = (
                            dst_root
                            / group_dir.name.replace(".", "/")
                            / artifact_dir.name
                            / version_dir.name
                            / src.name
                        )
                        result = place(src, dst, args.force, args.dry_run)
                        if result == "skipped" and args.dedupe:
                            result = dedupe(src, dst, args.dry_run)
                        if result.startswith("error"):
                            stats["error"] += 1
                            errors.append(f"{src} -> {dst}: {result}")
                        elif result in stats:
                            stats[result] += 1
                        else:
                            stats["error"] += 1
                            errors.append(f"未知结果 {result}: {src} -> {dst}")

    print(f"源：{src_root}")
    print(f"目标：{dst_root}")
    print(
        f"硬链接 {stats['linked']}，复制 {stats['copied']}，去重 {stats['deduped']}，"
        f"内容不一致 {stats['mismatch']}，已存在跳过 {stats['skipped']}，错误 {stats['error']}"
    )
    if args.dry_run:
        print("（dry-run，未写入）")
    for line in errors[:10]:
        print(f"  ! {line}", file=sys.stderr)
    return 0 if stats["error"] == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
