#!/usr/bin/env python3
"""Refreshes the download and star counts in index.html, in place. Needs only Python 3.10+ and a network connection.

Each number on the page sits in an element with data-n="<package>.<what>". Counts are rounded down, so the page never says
more than the source. Run it, look at the diff, and commit.
"""
import json
import pathlib
import re
import urllib.request

PAGE = pathlib.Path(__file__).resolve().parent.parent / "index.html"
REPOS = {"tensordict": "pytorch/tensordict", "physicsnemo": "NVIDIA/physicsnemo", "aerosandbox": "peterdsharpe/AeroSandbox", "neuralfoil": "peterdsharpe/NeuralFoil"}


def get(url):
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (peterdsharpe.github.io refresh_numbers.py)"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return response.read().decode()


def fetch(name):
    package, what = name.split(".")
    if what == "stars":
        return json.loads(get(f"https://api.github.com/repos/{REPOS[package]}"))["stargazers_count"]
    if what == "month":
        return json.loads(get(f"https://pypistats.org/api/packages/{package}/recent"))["data"]["last_month"]
    if what == "total":
        return int(re.search(r'totalDownloads\\?"\s*:\s*\\?"?(\d+)', get(f"https://pepy.tech/projects/{package}"))[1])
    if what == "dependents":
        return int(re.search(r"([\d,]+)\s+Repositories", get(f"https://github.com/{REPOS[package]}/network/dependents"))[1].replace(",", ""))
    raise ValueError(name)


def shown(n):
    """Two significant digits, rounded down: 28981356 -> '28 million', 4421 -> '4,400'."""
    step = 10 ** max(len(str(n)) - 2, 0)
    n = n // step * step
    return f"{n / 1e6:g} million" if n >= 1_000_000 else f"{n:,}"


def main():
    page = PAGE.read_text()
    for name in sorted(set(re.findall(r'data-n="([^"]+)"', page))):
        pattern = re.compile(rf'(data-n="{re.escape(name)}">)([^<]*)(<)')
        old = pattern.search(page)[2]
        try:
            n = fetch(name)
        except Exception as error:  # one source being down must not lose the others
            print(f"{name:24} kept {old!r}: {type(error).__name__}: {error}")
            continue
        page = pattern.sub(rf"\g<1>{shown(n)}\g<3>", page)
        print(f"{name:24} {n:>12,}  {old} -> {shown(n)}")
    PAGE.write_text(page)


if __name__ == "__main__":
    main()
