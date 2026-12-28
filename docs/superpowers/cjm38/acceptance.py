"""Map completed node:test checks to CJM labels. No service calls or test payloads."""
from collections import defaultdict
import csv
import hashlib
import json
from pathlib import Path
import re
import sys

BASE = Path(__file__).resolve().parent
ROOT = BASE.parents[2]
RESULTS = BASE / "results" / "acceptance"
SNAPSHOT = RESULTS / "evidence.json"


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def csv_rows(file):
    with (BASE / file).open(encoding="utf-8-sig", newline="") as src:
        return list(csv.reader(src))[1:]


def source_hash():
    paths = ["package.json", "package-lock.json"]
    for folder in ("src", "public", "scripts", "data", "test"):
        for path in (ROOT / folder).rglob("*"):
            rel = path.relative_to(ROOT)
            if path.is_file() and not any(k.startswith(".") or k == "__pycache__" for k in rel.parts):
                paths.append(rel.as_posix())
    digest = hashlib.sha256()
    for name in sorted(paths):
        file_sha = hashlib.sha256((ROOT / name).read_bytes()).hexdigest()
        digest.update(f"{name}\0{file_sha}\n".encode("utf-8"))
    return digest.hexdigest()


def collect(paths):
    source = source_hash()
    files = {}
    total = 0
    for path in paths:
        part = json.loads(Path(path).read_text())
        require(part.get("source") == source, f"Different source tree, rerun: {path}")
        info = part["totals"]
        require(info["tests"] == info["passed"] > 0 and
                not any(info[k] for k in ("failed", "skipped", "cancelled", "todo")),
                f"Incomplete run: {path}")
        total += info["tests"]
        for name, record in part["files"].items():
            require(name not in files, f"Duplicate test source: {name}")
            files[name] = record
    return {"source": source, "tests": total, "files": files}


def validate(data):
    require(data.get("source") == source_hash(), "Sources have changed. Rerun tests before updating acceptance.")
    tests = {str(p.relative_to(ROOT)) for p in (ROOT / "test").glob("v2*.test.js")}
    tests.add("test/clientAddresses.test.js")  # ISO-04 shares the address book with the legacy desk.
    require(tests == set(data["files"]), f"Test file set changed: {tests ^ set(data['files'])}")
    by_id = defaultdict(set)
    count = 0
    for name, record in data["files"].items():
        require(hashlib.sha256((ROOT / name).read_bytes()).hexdigest() == record["sha"],
                f"Rerun the updated tests: {name}")
        require(record["checks"], f"Missing results: {name}")
        for check in record["checks"]:
            require(check["ok"] and check["line"] > 0, f"Unsuccessful test: {name}")
            count += 1
            for code in check["ids"]:
                require(re.fullmatch(r"[A-Z]{2,6}-\d\d(-\d\d)?", code), "Unexpected label")
                by_id[code].add((name, check["line"]))
    require(count == data["tests"], "Result count mismatch")
    return by_id


def main():
    fresh = len(sys.argv) > 1
    data = collect(sys.argv[1:]) if fresh else json.loads(SNAPSHOT.read_text())
    ids = validate(data)
    tasks = csv_rows("progress.csv")
    cases = csv_rows("trace.csv")
    require(len(tasks) == 120 and len(cases) == 464, "Refresh trace.py and the expected registry size")
    matches = set(ids).intersection(case[4] for case in cases)
    require(len(matches) == len(cases), "Missing executed CJM labels")
    require(all(ids.get(t[0]) for t in tasks), "Missing executed task labels")
    # A label can describe a group of cases. Preserve that distinction so
    # an automated pass never overwrites the owner's acceptance record.
    widths = {(name, c["line"]): sum(k.startswith("AC-") for k in c["ids"])
              for name, record in data["files"].items() for c in record["checks"]}
    coverage = []
    for key, title, linked, state, marker, *_ in cases:
        checks = sorted(ids[marker], key=lambda x: (widths[x], x))
        refs = ", ".join(f"{Path(name).name}#{line}" for name, line in checks)
        coverage.append([key, title, linked, state, marker, len(checks),
                         sum(widths[c] == 1 for c in checks), refs])
    summary = []
    for task in tasks:
        key = task[0]
        files = set(task[8].split(", "))
        require(files <= data["files"].keys(), f"{key}: missing files {files - data['files'].keys()}")
        markers = {case[4] for case in cases if key in case[2].split(", ")}
        direct = markers & matches
        checks = ids[key].union(*(ids[m] for m in direct))
        evidence = ", ".join(sorted({f"{Path(f).name}#{n}" for f, n in checks}))
        summary.append([key, task[4], task[10], len(files), len(direct), len(markers),
                        ", ".join(sorted(markers - direct)), evidence or "Проверка по файлам модуля"])
    RESULTS.mkdir(exist_ok=True)
    if fresh:
        SNAPSHOT.write_text(json.dumps(data, sort_keys=True, separators=(",", ":")) + "\n")
    with (RESULTS / "checks.csv").open("w", encoding="utf-8-sig", newline="") as out:
        writer = csv.writer(out, lineterminator="\n")
        writer.writerow(["Задача", "Результат", "Приёмка", "Файлов пройдено", "AC в названиях",
                         "AC всего", "Без отдельной метки запуска", "Файл и строка прошедшей проверки"])
        writer.writerows(summary)
    with (RESULTS / "coverage.csv").open("w", encoding="utf-8-sig", newline="") as out:
        writer = csv.writer(out, lineterminator="\n")
        writer.writerow(["Сценарий", "Ситуация", "Задачи", "Статус задач", "Метка",
                         "Тестов с меткой", "Из них с одной меткой AC", "Файл и строка"])
        writer.writerows(coverage)
    print(f"{data['tests']} checks, {len(data['files'])} files, {len(tasks)} tasks, "
          f"{len(matches)}/{len(cases)} explicit scenario labels. No acceptance status changed.")


if __name__ == "__main__":
    main()
