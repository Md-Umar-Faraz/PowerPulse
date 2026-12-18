"""Create and verify a reproducible versioned archive of all 48 ML models and metadata."""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import shutil
import tarfile
import tempfile
from pathlib import Path

MODEL_FAMILIES = ("GradientBoosting", "RandomForest")
ARCHIVE_PROFILES = ("full", "gb-only")
HORIZONS = tuple(range(1, 25))
DEFAULT_VERSION = "v1"


def expected_artifact_filenames(profile: str = "full") -> list[str]:
    """Return the sorted list of expected model and metadata filenames for a profile."""
    if profile not in ARCHIVE_PROFILES:
        raise ValueError(f"Unsupported profile '{profile}'. Expected one of {ARCHIVE_PROFILES}.")
    binary_families = MODEL_FAMILIES if profile == "full" else ("GradientBoosting",)
    names: list[str] = []
    for family in MODEL_FAMILIES:
        include_binary = family in binary_families
        for horizon in HORIZONS:
            if include_binary:
                names.append(f"{family}_horizon_{horizon}h.joblib")
            names.append(f"{family}_horizon_{horizon}h_meta.json")
    return sorted(names)


def archive_stem(version: str = DEFAULT_VERSION, profile: str = "full") -> str:
    """Return deterministic archive stem for full or gb-only artifact profiles."""
    if profile not in ARCHIVE_PROFILES:
        raise ValueError(f"Unsupported profile '{profile}'. Expected one of {ARCHIVE_PROFILES}.")
    return f"ml-models-{version}" if profile == "full" else f"ml-models-gb-{version}"


def sha256_file(path: Path) -> str:
    """Compute hex SHA-256 digest of a file."""
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def build_archive(
    models_dir: Path,
    output_dir: Path,
    version: str = DEFAULT_VERSION,
    profile: str = "full",
) -> dict[str, object]:
    """Package expected artifacts into a reproducible .tar.gz with SHA-256 and manifest."""
    expected_names = expected_artifact_filenames(profile)
    actual_names = {p.name for p in models_dir.iterdir() if p.is_file()}
    missing = sorted(set(expected_names) - actual_names)
    if missing:
        raise RuntimeError(f"Missing required model artifacts in {models_dir}: {missing}")
    if profile == "full":
        extra = sorted(actual_names - set(expected_names))
        if extra:
            raise RuntimeError(f"Model directory mismatch in {models_dir}: extra={extra}")

    output_dir.mkdir(parents=True, exist_ok=True)
    stem = archive_stem(version, profile)
    archive_name = f"{stem}.tar.gz"
    archive_path = output_dir / archive_name
    sha_path = output_dir / f"{archive_name}.sha256"
    manifest_path = output_dir / f"{stem}-manifest.json"

    manifest_files: list[dict[str, object]] = []
    with archive_path.open("wb") as raw_out:
        with gzip.GzipFile(filename="", mode="wb", fileobj=raw_out, mtime=0) as gz_out:
            with tarfile.open(fileobj=gz_out, mode="w") as tar:
                for name in expected_names:
                    src = models_dir / name
                    size_bytes = src.stat().st_size
                    file_sha = sha256_file(src)
                    manifest_files.append(
                        {
                            "filename": name,
                            "size_bytes": size_bytes,
                            "sha256": file_sha,
                        }
                    )

                    info = tarfile.TarInfo(name=name)
                    info.size = size_bytes
                    info.mtime = 0
                    info.mode = 0o644
                    info.uid = 0
                    info.gid = 0
                    info.uname = "root"
                    info.gname = "root"
                    with src.open("rb") as src_handle:
                        tar.addfile(info, src_handle)

    archive_sha256 = sha256_file(archive_path)
    archive_size = archive_path.stat().st_size
    sha_path.write_text(f"{archive_sha256}  {archive_name}\n", encoding="utf-8")

    manifest = {
        "version": version,
        "profile": profile,
        "archive_filename": archive_name,
        "archive_size_bytes": archive_size,
        "archive_sha256": archive_sha256,
        "file_count": len(manifest_files),
        "joblib_count": sum(1 for item in manifest_files if str(item["filename"]).endswith(".joblib")),
        "metadata_count": sum(
            1 for item in manifest_files if str(item["filename"]).endswith("_meta.json")
        ),
        "files": manifest_files,
    }
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return manifest


def verify_archive(
    archive_path: Path,
    sha_path: Path,
    manifest_path: Path,
    profile: str = "full",
) -> dict[str, object]:
    """Verify archive SHA-256, extract into a temp dir, and validate all expected files against manifest."""
    expected_names = expected_artifact_filenames(profile)
    expected_count = len(expected_names)

    expected_sha_line = sha_path.read_text(encoding="utf-8").strip().split()[0].lower()
    actual_archive_sha = sha256_file(archive_path).lower()
    if actual_archive_sha != expected_sha_line:
        raise RuntimeError(
            f"Archive SHA-256 mismatch: expected {expected_sha_line}, got {actual_archive_sha}"
        )

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest["archive_sha256"].lower() != actual_archive_sha:
        raise RuntimeError("Manifest archive_sha256 does not match archive file.")
    if manifest.get("profile", "full") != profile:
        raise RuntimeError(
            f"Manifest profile mismatch: expected '{profile}', got '{manifest.get('profile')}'."
        )

    expected_files = {item["filename"]: item for item in manifest["files"]}
    if len(expected_files) != expected_count or sorted(expected_files.keys()) != expected_names:
        raise RuntimeError(
            f"Expected {expected_count} files for profile '{profile}' in manifest, got {len(expected_files)}"
        )

    temp_dir = Path(tempfile.mkdtemp(prefix="powerpulse_verify_"))
    try:
        with tarfile.open(archive_path, mode="r:gz") as tar:
            members = tar.getmembers()
            if len(members) != expected_count:
                raise RuntimeError(f"Expected {expected_count} tar members, got {len(members)}")
            for member in members:
                if not member.isfile() or "/" in member.name or "\\" in member.name or member.name.startswith("."):
                    raise RuntimeError(f"Unsafe or unexpected tar member: {member.name}")
            tar.extractall(path=temp_dir, filter="data")

        extracted_names = sorted(p.name for p in temp_dir.iterdir() if p.is_file())
        if extracted_names != expected_names:
            raise RuntimeError("Extracted filenames do not match manifest.")

        for name, item in expected_files.items():
            extracted = temp_dir / name
            if extracted.stat().st_size != item["size_bytes"]:
                raise RuntimeError(f"Size mismatch for {name}")
            if sha256_file(extracted) != item["sha256"]:
                raise RuntimeError(f"SHA-256 mismatch for {name}")
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)

    return {
        "verified": True,
        "profile": profile,
        "archive_filename": archive_path.name,
        "archive_size_bytes": archive_path.stat().st_size,
        "archive_sha256": actual_archive_sha,
        "verified_files": len(expected_files),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Package and verify PowerPulse ML model artifacts.")
    parser.add_argument("--models-dir", type=Path, default=Path("ml/models"))
    parser.add_argument("--output-dir", type=Path, default=Path("dist"))
    parser.add_argument("--version", default=DEFAULT_VERSION)
    parser.add_argument("--profile", choices=ARCHIVE_PROFILES, default="full")
    parser.add_argument("--verify-only", action="store_true")
    args = parser.parse_args()

    stem = archive_stem(args.version, args.profile)
    archive_path = args.output_dir / f"{stem}.tar.gz"
    sha_path = args.output_dir / f"{stem}.tar.gz.sha256"
    manifest_path = args.output_dir / f"{stem}-manifest.json"

    if not args.verify_only:
        build_archive(args.models_dir, args.output_dir, args.version, args.profile)

    result = verify_archive(archive_path, sha_path, manifest_path, args.profile)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
