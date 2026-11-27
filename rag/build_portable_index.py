#!/usr/bin/env python3
"""
Export chunks from rag_db/chroma.sqlite3 into a lightweight, zero-dependency
gzipped JSON corpus (rag_db/manual_corpus.json.gz) so the repository works
out-of-the-box without requiring Ollama, bge-m3, or ChromaDB.
"""
from __future__ import annotations

import argparse
import gzip
import json
import sqlite3
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
DEFAULT_DB_DIR = ROOT_DIR / "rag_db"


def export_portable_corpus(db_dir: Path = DEFAULT_DB_DIR) -> tuple[int, Path]:
    sqlite_path = db_dir / "chroma.sqlite3"
    out_path = db_dir / "manual_corpus.json.gz"
    if not sqlite_path.exists():
        raise FileNotFoundError(f"chroma.sqlite3 not found at {sqlite_path}")

    uri = sqlite_path.resolve().as_uri() + "?mode=ro"
    con = sqlite3.connect(uri, uri=True, timeout=10.0)
    try:
        rows = con.execute(
            """
            SELECT m_src.string_value, m_pg.int_value, m_chk.int_value, f.string_value
            FROM embedding_fulltext_search f
            JOIN embeddings e ON e.id = f.rowid
            LEFT JOIN embedding_metadata m_src ON m_src.id = e.id AND m_src.key = 'source'
            LEFT JOIN embedding_metadata m_pg ON m_pg.id = e.id AND m_pg.key = 'page'
            LEFT JOIN embedding_metadata m_chk ON m_chk.id = e.id AND m_chk.key = 'chunk'
            ORDER BY m_src.string_value, m_pg.int_value, m_chk.int_value
            """
        ).fetchall()
    finally:
        con.close()

    records = [
        {
            "s": str(src or "?"),
            "p": int(pg) if pg is not None else 0,
            "c": int(chk) if chk is not None else 0,
            "t": str(text or ""),
        }
        for src, pg, chk, text in rows
        if text
    ]

    payload = json.dumps(records, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(out_path, "wb", compresslevel=9) as gz:
        gz.write(payload)

    return len(records), out_path


def main() -> int:
    parser = argparse.ArgumentParser(description="Build portable zero-model RAG corpus from chroma.sqlite3.")
    parser.add_argument("--db-dir", type=Path, default=DEFAULT_DB_DIR)
    args = parser.parse_args()
    count, out_path = export_portable_corpus(args.db_dir)
    size_kb = out_path.stat().st_size / 1024.0
    print(f"[OK] Exported {count} chunks -> {out_path} ({size_kb:.1f} KB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
