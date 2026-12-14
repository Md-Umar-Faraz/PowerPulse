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
HORIZONS = tuple(range(1, 25))
DEFAULT_VERSION = "v1"


def expected_artifact_filenames() -> list[str]:
    """Return the sorted list of all 96 expected model and metadata filenames."""
    names: list[str] = []
    for family in MODEL_FAMILIES:
        for horizon in HORIZONS:
            names.append(f"{family}_horizon_{horizon}h.joblib")
            names.append(f"{family}_horizon_{horizon}h_meta.json")
    return sorted(names)


def sha256_file(path: Path) -> str:
    """Compute hex SHA-256 digest of a file."""
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def build_archive(models_dir: Path, output_dir: Path, version: str = DEFAULT_VERSION) -> dict[str, object]:
    """Package all 96 artifacts into a reproducible .tar.gz with SHA-256 and manifest."""
    expected_names = expected_artifact_filenames()
    actual_names = sorted(p.name for p in models_dir.iterdir() if p.is_file())
    if actual_names != expected_names:
        missing = sorted(set(expected_names) - set(actual_names))
        extra = sorted(set(actual_names) - set(expected_names))
        raise RuntimeError(
            f"Model directory mismatch in {models_dir}: missing={missing}, extra={extra}"
        )

    output_dir.mkdir(parents=True, exist_ok=True)
    archive_name = f"ml-models-{version}.tar.gz"
    archive_path = output_dir / archive_name
    sha_path = output_dir / f"{archive_name}.sha256"
    manifest_path = output_dir / f"ml-models-{version}-manifest.json"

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


def verify_archive(archive_path: Path, sha_path: Path, manifest_path: Path) -> dict[str, object]:
    """Verify archive SHA-256, extract into a temp dir, and validate all 96 files against manifest."""
    expected_sha_line = sha_path.read_text(encoding="utf-8").strip().split()[0].lower()
    actual_archive_sha = sha256_file(archive_path).lower()
    if actual_archive_sha != expected_sha_line:
        raise RuntimeError(
            f"Archive SHA-256 mismatch: expected {expected_sha_line}, got {actual_archive_sha}"
        )

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest["archive_sha256"].lower() != actual_archive_sha:
        raise RuntimeError("Manifest archive_sha256 does not match archive file.")

    expected_files = {item["filename"]: item for item in manifest["files"]}
    if len(expected_files) != 96:
        raise RuntimeError(f"Expected 96 files in manifest, got {len(expected_files)}")

    temp_dir = Path(tempfile.mkdtemp(prefix="powerpulse_verify_"))
    try:
        with tarfile.open(archive_path, mode="r:gz") as tar:
            members = tar.getmembers()
            if len(members) != 96:
                raise RuntimeError(f"Expected 96 tar members, got {len(members)}")
            for member in members:
                if not member.isfile() or "/" in member.name or "\\" in member.name or member.name.startswith("."):
                    raise RuntimeError(f"Unsafe or unexpected tar member: {member.name}")
            tar.extractall(path=temp_dir, filter="data")

        extracted_names = sorted(p.name for p in temp_dir.iterdir() if p.is_file())
        if extracted_names != sorted(expected_files.keys()):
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
    parser.add_argument("--verify-only", action="store_true")
    args = parser.parse_args()

    archive_path = args.output_dir / f"ml-models-{args.version}.tar.gz"
    sha_path = args.output_dir / f"ml-models-{args.version}.tar.gz.sha256"
    manifest_path = args.output_dir / f"ml-models-{args.version}-manifest.json"

    if not args.verify_only:
        build_archive(args.models_dir, args.output_dir, args.version)

    result = verify_archive(archive_path, sha_path, manifest_path)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
