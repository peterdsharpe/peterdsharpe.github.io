#!/usr/bin/env python3
"""Builds publications/index.html and publications/publications.bib from scripts/publications.bib. Needs only Python 3.10+."""
import html
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parent.parent
FIRST_GROUP = "Physics-AI, machine learning, and engineering design"
ACCENTS = {r"\'e": "é", r"\"o": "ö", r"\"u": "ü", "--": "–"}


def parse(text):
    """Entries of a well-formed .bib file, in order: (type, key, {field: value})."""
    for m in re.finditer(r"@(\w+)\{([^,\s]+),(.*?)\n\}", text, re.S):
        fields = {}
        for f in re.finditer(r"\n\s*([\w-]+)\s*=\s*\{(.*?)\}(?=,?\s*(?:\n|$))", m[3], re.S):
            fields[f[1]] = " ".join(f[2].split())
        yield m[1], m[2], fields


def plain(value):
    for a, b in ACCENTS.items():
        value = value.replace(a, b)
    return value.replace("{", "").replace("}", "")


def authors(fields):
    if "x-authors" in fields:
        names = fields["x-authors"]
    else:
        people = [" ".join(reversed(n.split(", "))) if ", " in n else n for n in plain(fields["author"]).split(" and ")]
        names = ", ".join(people[:-1]) + (", and " if len(people) > 2 else " and " if len(people) == 2 else "") + people[-1]
    if fields.get("x-coauthors") == "equal":
        names = names.replace("Peter Sharpe, Carmelo Gonzales", "Peter Sharpe*, Carmelo Gonzales*") + " (*co-leads)"
    return re.sub(r"(Peter (?:D\. )?Sharpe)", r"<strong>\1</strong>", html.escape(names, quote=False))


def bibtex(kind, key, fields):
    kept = {k: v for k, v in fields.items() if not k.startswith("x-")}
    width = max(map(len, kept))
    return f"@{kind}{{{key},\n" + ",\n".join(f"  {k:<{width}} = {{{v}}}" for k, v in kept.items()) + "\n}"


def item(kind, key, f):
    links = [part.strip().rsplit(" ", 1) for part in f.get("x-links", "").split(";") if part.strip()]
    if not any(label in ("Paper", "OpenReview") for label, _ in links):
        url = f"https://doi.org/{f['doi']}" if "doi" in f else f.get("url")
        if url:
            links.insert(0, ["Patent" if "patent" in url else "Thesis" if "thesis" in kind else "Paper", url])
    title = html.escape(plain(f["title"]), quote=False)
    first = links[0][1] if links else None
    rows = [f'<h3>{f"<a href={chr(34)}{html.escape(first)}{chr(34)}>{title}</a>" if first else title}</h3>', f'<p class="authors">{authors(f)}</p>', f'<p class="meta">{html.escape(f["x-venue"], quote=False)}</p>']
    if "x-summary" in f:
        rows.append(f'<p class="summary">{html.escape(f["x-summary"], quote=False)}</p>')
    more = "".join(f'<a href="{html.escape(u)}">{label.replace("_", " ")}</a> ' for label, u in links)
    rows.append(f'<p class="links">{more}<button type="button" data-bib="{html.escape(bibtex(kind, key, f))}">Copy BibTeX</button></p>')
    return f'<li id="{key}"><span class="year">{f["year"]}</span><div>' + "\n".join(rows) + "</div></li>"


def main():
    entries = list(parse((ROOT / "scripts/publications.bib").read_text()))
    groups = {}
    for e in entries:
        groups.setdefault(e[2].get("x-group", FIRST_GROUP), []).append(e)
    sections = []
    for name, members in groups.items():
        members.sort(key=lambda e: -int(e[2]["year"]))  # stable: the file's order within a year
        sections.append(f"<section>\n<h2>{name}</h2>\n<ol class=\"pubs\">\n" + "\n".join(item(*e) for e in members) + "\n</ol>\n</section>")
    page = (ROOT / "scripts/publications.template.html").read_text().replace("<!-- ENTRIES -->", "\n".join(sections))
    (ROOT / "publications/index.html").write_text(page)
    (ROOT / "publications/publications.bib").write_text("\n\n".join(bibtex(*e) for e in entries) + "\n")
    print(f"{len(entries)} entries in {len(groups)} groups")


if __name__ == "__main__":
    main()
