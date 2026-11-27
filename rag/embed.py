#!/usr/bin/env python3
"""
GX-Bridge RAG Indexer:
Parse Mitsubishi GX Works2 PDF manuals via pymupdf4llm, embed with local Ollama (bge-m3),
and store persistently in ChromaDB (cosine space) with incremental per-file skip support.
"""
from __future__ import annotations

import argparse
import os
import re
import sys
import time
from pathlib import Path

import chromadb
import ollama
import pymupdf4llm


ROOT_DIR = Path(__file__).resolve().parent.parent
DEFAULT_DOCS_DIR = ROOT_DIR / "공식문서"
DEFAULT_DB_DIR = ROOT_DIR / "rag_db"


def clean_text(text: str) -> str:
    text = text.encode("utf-8", errors="ignore").decode("utf-8", errors="ignore")
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def split_chunks(text: str, chunk_size: int, overlap: int) -> list[str]:
    if not text:
        return []
    if len(text) <= chunk_size:
        return [text]

    chunks: list[str] = []
    start = 0
    step_min = max(200, chunk_size - overlap)
    while start < len(text):
        end = min(len(text), start + chunk_size)
        if end < len(text):
            # Prefer breaking on paragraph or newline boundary
            para = text.rfind("\n\n", start + step_min // 2, end)
            nl = text.rfind("\n", start + step_min // 2, end)
            if para > start:
                end = para
            elif nl > start:
                end = nl
        piece = text[start:end].strip()
        if piece:
            chunks.append(piece)
        if end >= len(text):
            break
        start = max(start + 1, end - overlap)
    return chunks


def extract_pdf_pages(pdf_path: Path) -> list[tuple[int, str]]:
    page_docs = pymupdf4llm.to_markdown(str(pdf_path), page_chunks=True)
    pages: list[tuple[int, str]] = []
    for idx, item in enumerate(page_docs, start=1):
        if isinstance(item, dict):
            meta = item.get("metadata") or {}
            page_no = int(meta.get("page", idx))
            txt = clean_text(str(item.get("text", "")))
        else:
            page_no = idx
            txt = clean_text(str(item))
        if txt:
            pages.append((page_no, txt))
    return pages


def get_indexed_sources(collection) -> set[str]:
    existing = collection.get(include=["metadatas"])
    sources: set[str] = set()
    for meta in existing.get("metadatas") or []:
        if isinstance(meta, dict) and meta.get("source"):
            sources.add(str(meta["source"]))
    return sources


def embed_batch(embed_model: str, texts: list[str]) -> list[list[float]]:
    resp = ollama.embed(model=embed_model, input=texts)
    embeddings = resp.get("embeddings") if isinstance(resp, dict) else getattr(resp, "embeddings", None)
    if not embeddings or len(embeddings) != len(texts):
        raise RuntimeError(f"Ollama embed returned unexpected vector count for model '{embed_model}'")
    return [list(vec) for vec in embeddings]


def index_file(
    file_path: Path,
    collection,
    embed_model: str,
    chunk_size: int,
    overlap: int,
    batch_size: int,
) -> int:
    t0 = time.time()
    source_name = file_path.name
    ext = file_path.suffix.lower()

    if ext == ".pdf":
        pages = extract_pdf_pages(file_path)
    else:
        raw = clean_text(file_path.read_text(encoding="utf-8", errors="ignore"))
        pages = [(1, raw)] if raw else []

    docs: list[str] = []
    metas: list[dict] = []
    ids: list[str] = []

    for page_no, page_text in pages:
        for c_idx, chunk in enumerate(split_chunks(page_text, chunk_size, overlap)):
            docs.append(f"[{source_name} p.{page_no}]\n{chunk}")
            metas.append({
                "source": source_name,
                "page": page_no,
                "chunk": c_idx,
            })
            ids.append(f"{source_name}__p{page_no}__c{c_idx}")

    if not docs:
        print(f"[SKIP] {source_name}: 추출된 텍스트 없음")
        return 0

    total = len(docs)
    for i in range(0, total, batch_size):
        b_docs = docs[i : i + batch_size]
        b_metas = metas[i : i + batch_size]
        b_ids = ids[i : i + batch_size]
        vectors = embed_batch(embed_model, b_docs)
        collection.upsert(ids=b_ids, documents=b_docs, metadatas=b_metas, embeddings=vectors)
        done = min(i + len(b_docs), total)
        print(f"  -> {source_name}: {done}/{total} 청크 저장 완료", end="\r", flush=True)

    elapsed = time.time() - t0
    print(f"[OK] {source_name}: {len(pages)}p / {total} 청크 임베딩 완료 ({elapsed:.1f}s)     ")
    return total


def main() -> int:
    parser = argparse.ArgumentParser(description="Embed GX Works2 PDFs into local ChromaDB using Ollama bge-m3.")
    parser.add_argument("--docs-dir", type=Path, default=DEFAULT_DOCS_DIR, help="PDF 매뉴얼 폴더 경로")
    parser.add_argument("--db-dir", type=Path, default=DEFAULT_DB_DIR, help="ChromaDB 저장 폴더 경로")
    parser.add_argument("--collection", default="gx2_manuals", help="ChromaDB 컬렉션 이름")
    parser.add_argument("--files", nargs="*", default=None, help="특정 파일명만 선택 임베딩 (예: sh080780engq.pdf)")
    parser.add_argument("--chunk-size", type=int, default=1200, help="청크 최대 길이(문자)")
    parser.add_argument("--overlap", type=int, default=200, help="청크 겹침 길이(문자)")
    parser.add_argument("--batch-size", type=int, default=16, help="임베딩 배치 크기")
    parser.add_argument("--embed-model", default="bge-m3", help="Ollama 임베딩 모델명")
    parser.add_argument("--force", action="store_true", help="이미 임베딩된 파일도 다시 덮어쓰기")
    parser.add_argument("--reset", action="store_true", help="기존 컬렉션을 삭제하고 처음부터 다시 생성")
    args = parser.parse_args()

    if not args.docs_dir.exists():
        print(f"[ERROR] 문서 폴더를 찾을 수 없습니다: {args.docs_dir}", file=sys.stderr)
        return 1

    args.db_dir.mkdir(parents=True, exist_ok=True)
    client = chromadb.PersistentClient(path=str(args.db_dir))

    if args.reset:
        try:
            client.delete_collection(args.collection)
            print(f"[INFO] 기존 컬렉션 '{args.collection}' 삭제 완료")
        except Exception:
            pass

    collection = client.get_or_create_collection(
        name=args.collection,
        metadata={"hnsw:space": "cosine"},
    )

    if args.files:
        targets = []
        for fn in args.files:
            p = Path(fn) if os.path.isabs(fn) else (args.docs_dir / fn)
            if not p.exists():
                print(f"[WARN] 파일 없음: {p}")
            else:
                targets.append(p)
    else:
        targets = sorted(
            [p for p in args.docs_dir.iterdir() if p.is_file() and p.suffix.lower() in {".pdf", ".md", ".txt"}]
        )

    if not targets:
        print(f"[WARN] 임베딩할 파일이 없습니다 ({args.docs_dir}).")
        return 1

    indexed = set() if args.force else get_indexed_sources(collection)
    added_total = 0

    print(f"[INFO] DB 경로: {args.db_dir} | 컬렉션: {args.collection} | 임베딩 모델: {args.embed_model}")
    for file_path in targets:
        if file_path.name in indexed:
            print(f"[SKIP] {file_path.name} (이미 DB에 존재함, 재색인은 --force 사용)")
            continue
        added_total += index_file(
            file_path=file_path,
            collection=collection,
            embed_model=args.embed_model,
            chunk_size=args.chunk_size,
            overlap=args.overlap,
            batch_size=args.batch_size,
        )

    print(f"[DONE] 이번 실행 추가 청크: {added_total} | 전체 DB 청크 수: {collection.count()}")
    portable_path = args.db_dir / "manual_corpus.json.gz"
    if added_total > 0 or not portable_path.exists():
        try:
            from build_portable_index import export_portable_corpus
            cnt, out_p = export_portable_corpus(args.db_dir)
            print(f"[DONE] 포터블 제로모델 인덱스 갱신: {cnt}청크 -> {out_p}")
        except Exception as ex:
            print(f"[WARN] 포터블 인덱스 갱신 생략: {ex}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
