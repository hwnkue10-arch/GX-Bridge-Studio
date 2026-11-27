#!/usr/bin/env python3
"""
GX-Bridge RAG Query CLI:
Zero-dependency portable Okapi BM25+ & bilingual PLC search over rag_db/manual_corpus.json.gz
(+ optional rag_db/qcpu_instructions_ref.json & chroma.sqlite3), with automatic hybrid upgrade
when ChromaDB + Ollama (bge-m3) are available.
"""
from __future__ import annotations

import argparse
import gzip
import json
import math
import os
import re
import sqlite3
import sys
from collections import Counter
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
DEFAULT_DB_DIR = ROOT_DIR / "rag_db"

SYSTEM_PROMPT = """당신은 미쓰비시(MITSUBISHI) MELSEC-Q / GX Works2 PLC 제어 전문가입니다.
아래 [참고 매뉴얼 발췌]를 근거로 정확하게 답하고, GX-Bridge Studio에서 바로 실행 가능한 형식으로 출력하세요.
- 단일 POU 코드: ```plc ... ``` 블록 (LD, LDI, AND, ANI, OR, ORI, LDP, LDF, LD>= 등, OUT, SET, RST, MOV, INCP, MPS/MRD/MPP, MC/MCR, CJ/CJP/SCJ/JMP, CALL/CALLP/SRET/FEND, FOR/NEXT/BREAK, P0 포인터, END 포함)
- 다중 POU + 가상설비 설계 시: ```json ... ``` 블록 ({ "pous": [...], "globalLabels": [...], "plantRules": [...], "scenario": {...} })
- 매뉴얼에 없는 추측은 사실처럼 말하지 말고, 불필요한 서론 없이 핵심만 간결히 답하세요."""


def load_env_files() -> None:
    try:
        from dotenv import load_dotenv
    except ImportError:
        return
    for env_path in (Path(__file__).resolve().parent / ".env", ROOT_DIR / ".env"):
        if env_path.exists():
            load_dotenv(env_path, override=False)


# Mnemonics that collide with common lowercase English words; require uppercase or operand syntax
AMBIGUOUS_ENGLISH_MNEMONICS = {
    "FOR", "NEXT", "CALL", "BREAK", "OUT", "SET", "AND", "OR", "END",
    "TO", "FROM", "STOP", "RET", "MC", "INC", "DEC", "ADD", "SUB",
    "MUL", "DIV", "INT", "MEAN", "TEST", "SWAP", "SIN", "COS", "TAN",
}

ALL_PLC_MNEMONICS = {
    "LD", "LDI", "LDP", "LDF", "AND", "ANI", "ANDP", "ANDF", "OR", "ORI", "ORP", "ORF",
    "ORB", "ANB", "MPS", "MRD", "MPP", "INV", "MEP", "MEF", "EGP", "EGF",
    "OUT", "OUTH", "SET", "RST", "PLS", "PLF", "FF", "ALT", "ALTP",
    "MOV", "MOVP", "DMOV", "DMOVP", "EMOV", "EMOVP", "BMOV", "BMOVP", "FMOV", "FMOVP",
    "CML", "CMLP", "DCML", "DCMLP", "XCH", "XCHP", "DXCH", "DXCHP",
    "BCD", "BCDP", "DBCD", "DBCDP", "BIN", "BINP", "DBIN", "DBINP",
    "ZRST", "ZRSTP", "BKRST", "BKRSTP",
    "INC", "INCP", "DEC", "DECP", "DINC", "DINCP", "DDEC", "DDECP",
    "ADD", "ADDP", "SUB", "SUBP", "MUL", "MULP", "DIV", "DIVP",
    "DADD", "DADDP", "DSUB", "DSUBP", "DMUL", "DMULP", "DDIV", "DDIVP",
    "EADD", "EADDP", "ESUB", "ESUBP", "EMUL", "EMULP", "EDIV", "EDIVP",
    "FLT", "FLTP", "DFLT", "DFLTP", "INT", "INTP", "DINT", "DINTP",
    "WSUM", "WSUMP", "DWSUM", "DWSUMP", "MEAN", "MEANP", "DELTA", "DELTAP",
    "CMP", "CMPP", "DCMP", "DCMPP", "ZCP", "ZCPP", "DZCP", "DZCPP",
    "DECO", "DECOP", "ENCO", "ENCOP", "BSET", "BSETP", "BRST", "BRSTP",
    "TEST", "TESTP", "DTEST", "DTESTP", "SFR", "SFRP", "SFL", "SFLP",
    "SFTL", "SFTLP", "SFTR", "SFTRP", "BSFR", "BSFRP", "BSFL", "BSFLP",
    "ROL", "ROLP", "ROR", "RORP", "NEG", "NEGP", "SWAP", "SWAPP",
    "WAND", "WANDP", "WOR", "WORP", "WXOR", "WXORP",
    "SQR", "SQRP", "ESQR", "ESQRP", "SIN", "COS", "TAN",
    "MC", "MCR", "CJ", "CJP", "SCJ", "JMP", "JMPP", "GOEND",
    "CALL", "CALLP", "ECALL", "ECALLP", "RET", "SRET", "IRET",
    "EI", "DI", "FEND", "FOR", "NEXT", "BREAK", "BREAKP", "STOP", "NOP", "END",
    "FROM", "TO", "FB", "FUN", "ENDFB", "QD75", "Q64AD", "Q64DA", "QJ71", "QJ61",
}

PAIRED_INSTRUCTION_GROUPS = [
    ({"MC", "MCR"}, {"MC", "MCR"}),
    ({"CJ", "CJP", "SCJ", "JMP", "JMPP"}, {"CJ", "SCJ", "P0", "P10"}),
    ({"CALL", "CALLP", "ECALL", "FEND", "SRET"}, {"CALL", "FEND", "SRET"}),
    ({"FOR", "NEXT", "BREAK", "BREAKP"}, {"FOR", "NEXT", "BREAK"}),
]

KO_PLC_SYNONYMS: dict[str, list[str]] = {
    # Control flow
    "마스터": ["MC", "MCR", "master control", "nest"],
    "마스터컨트롤": ["MC", "MCR", "master control", "nest"],
    "마스터 컨트롤": ["MC", "MCR", "master control", "nest"],
    "구간제어": ["MC", "MCR", "master control"],
    "구간 제어": ["MC", "MCR", "master control"],
    "일괄오프": ["MC", "MCR", "master control"],
    "네스트": ["MC", "MCR", "N0", "nest"],
    "점프": ["CJ", "CJP", "SCJ", "JMP", "conditional jump", "pointer"],
    "조건점프": ["CJ", "CJP", "SCJ", "conditional jump", "pointer"],
    "스캔점프": ["SCJ", "CJ", "delayed jump"],
    "지연점프": ["SCJ", "CJ"],
    "건너뛰": ["CJ", "SCJ", "conditional jump"],
    "분기": ["CJ", "MPS", "MRD", "MPP", "branch"],
    "서브루틴": ["CALL", "CALLP", "SRET", "FEND", "subroutine"],
    "하위프로그램": ["CALL", "SRET", "FEND", "subroutine"],
    "복귀": ["SRET", "RET", "IRET", "return"],
    "리턴": ["SRET", "RET", "IRET"],
    "메인종료": ["FEND", "SRET"],
    "반복문": ["FOR", "NEXT", "BREAK", "loop"],
    "반복": ["FOR", "NEXT", "BREAK", "loop"],
    "루프": ["FOR", "NEXT", "BREAK", "loop"],
    "탈출": ["BREAK", "BREAKP", "FOR", "NEXT"],
    "중단": ["BREAK", "STOP", "MCR"],
    "포인터": ["pointer", "P0", "CJ", "CALL", "I0"],
    # Core PLC concepts
    "자기유지": ["self-holding", "latch", "OUT", "SET"],
    "인터록": ["interlock"],
    "이중코일": ["double coil", "OUT", "SET", "RST"],
    "래치": ["latch", "SET", "RST", "ST"],
    "펑션블록": ["function block", "FB", "ENDFB"],
    "펑션": ["function block", "FB"],
    "라벨": ["label", "global label", "local label"],
    "글로벌": ["global label"],
    "로컬": ["local label"],
    "타이머": ["timer", "OUT", "ST"],
    "적산타이머": ["retentive timer", "ST", "RST"],
    "카운터": ["counter", "C0", "RST"],
    "특수릴레이": ["special relay", "SM400", "SM412", "SM0"],
    "특수레지스터": ["special register", "SD0", "SD200", "SD520"],
    "버퍼메모리": ["buffer memory", "FROM", "TO", "U0"],
    "에러코드": ["error code", "SD0", "SM0"],
    "에러": ["error", "error code", "SD0"],
    "오류코드": ["error code", "SD0"],
    "알람": ["alarm", "error", "SD0"],
    "아날로그": ["analog", "Q64AD", "Q64DA", "A/D", "D/A"],
    "위치결정": ["positioning", "QD75"],
    "서보": ["servo", "positioning", "QD75"],
    "통신": ["communication", "ethernet", "serial", "QJ71"],
    "이더넷": ["ethernet", "SLMP", "QJ71"],
    "인덱스": ["index register", "Z0"],
    "인터럽트": ["interrupt", "IRET", "EI", "DI"],
    "고정스캔": ["fixed scan"],
    "초기": ["initial", "SM402"],
    "스캔": ["scan", "SD520", "watchdog"],
    "워치독": ["watchdog", "SD201"],
    "펄스": ["pulse", "LDP", "LDF", "PLS", "PLF"],
    "상승": ["rising", "LDP", "ANDP", "PLS", "MEP"],
    "하강": ["falling", "LDF", "ANDF", "PLF", "MEF"],
    "비교": ["comparison", "CMP", "ZCP"],
    "전송": ["transfer", "MOV", "DMOV", "BMOV"],
    "일괄리셋": ["BKRST", "ZRST", "block reset"],
    "시프트": ["shift", "SFTL", "SFTR", "ROL", "ROR"],
    "호출": ["CALL", "instance", "FB"],
    "런중수정": ["online program change", "online change"],
    "온라인": ["online", "monitoring"],
    "파라미터": ["parameter", "PLC parameter"],
    "내보내기": ["CSV", "export"],
    "임포트": ["CSV", "import"],
}


def is_toc_chunk(text: str) -> bool:
    """Detect table-of-contents / index leader-dot chunks so real body pages rank first."""
    if not text:
        return False
    if len(re.findall(r"(?:\.\s*){5,}", text)) >= 2:
        return True
    if text.count("|") >= 8 and len(re.findall(r"\d+\s*-\s*\d+", text)) >= 4:
        return True
    return False


def _has_plc_mnemonic(text: str, sym: str) -> int:
    """Count occurrences of a PLC mnemonic safely (case-sensitive for ambiguous words)."""
    if sym in AMBIGUOUS_ENGLISH_MNEMONICS:
        pat = re.compile(rf"(?<![A-Za-z0-9_]){re.escape(sym)}(?![A-Za-z0-9_])")
        return len(pat.findall(text))
    pat = re.compile(rf"(?<![A-Za-z0-9_]){re.escape(sym)}(?![A-Za-z0-9_])", re.IGNORECASE)
    return len(pat.findall(text))


def _tokenize_for_bm25(text: str) -> list[str]:
    """Tokenize bilingual EN/KO + PLC mnemonic text for Okapi BM25+."""
    tokens: list[str] = []
    for raw in re.findall(r"[A-Za-z0-9_\\]+|[가-힣]{2,}", text):
        if re.fullmatch(r"[A-Za-z0-9_\\]+", raw):
            up = raw.upper()
            if up in AMBIGUOUS_ENGLISH_MNEMONICS:
                if raw == up:
                    tokens.append(f"OP:{up}")
                else:
                    tokens.append(raw.lower())
            else:
                tokens.append(raw.lower())
        else:
            tokens.append(raw)
    return tokens


def extract_search_tokens(query: str) -> tuple[list[str], list[str]]:
    """Return (plc_symbols, general_terms) extracted from query for hybrid / BM25+ search."""
    upper_q = query.upper()
    plc_devs = re.findall(r"\b(?:SM|SD|SB|SW|STN|ST|ZR|TN|CN|X|Y|M|D|B|W|T|C|L|F|V|Z|R|P|N|I)\d+[A-F0-9]*\b", upper_q)
    raw_alpha = re.findall(r"[A-Za-z0-9+<>=\-]+", query)
    plc_ops = [w.upper() for w in raw_alpha if w.upper() in ALL_PLC_MNEMONICS]
    ordered_syms = list(dict.fromkeys(plc_devs + plc_ops))

    words = [w for w in re.findall(r"[A-Za-z0-9가-힣_]{2,}", query) if w.upper() not in set(ordered_syms)]
    expanded: list[str] = list(words)
    low_q = query.lower()
    for ko, syns in KO_PLC_SYNONYMS.items():
        if ko in low_q:
            for syn in syns:
                syn_up = syn.upper()
                if syn_up in ALL_PLC_MNEMONICS or re.fullmatch(r"(?:SM|SD|P|N|I|U)\d+", syn_up):
                    if syn_up not in ordered_syms:
                        ordered_syms.append(syn_up)
                else:
                    expanded.append(syn)
    ordered_words = list(dict.fromkeys(expanded))[:18]
    return ordered_syms, ordered_words


def open_chroma_sqlite_readonly(db_dir: Path) -> sqlite3.Connection | None:
    sqlite_path = db_dir / "chroma.sqlite3"
    if not sqlite_path.exists():
        return None
    uri = sqlite_path.resolve().as_uri() + "?mode=ro"
    return sqlite3.connect(uri, uri=True, timeout=5.0)


def load_portable_corpus(db_dir: Path) -> tuple[list[dict], str]:
    """
    Load chunks from manual_corpus.json.gz (preferred) or chroma.sqlite3,
    plus qcpu_instructions_ref.json curated specs.
    """
    docs: list[dict] = []
    source_kind = "none"

    gz_path = db_dir / "manual_corpus.json.gz"
    if gz_path.exists():
        with gzip.open(gz_path, "rt", encoding="utf-8") as fh:
            raw_list = json.load(fh)
        for item in raw_list:
            txt = str(item.get("t", "") or "")
            if not txt:
                continue
            src = str(item.get("s", "?"))
            pg = int(item.get("p", 0) or 0)
            chk = int(item.get("c", 0) or 0)
            docs.append({
                "id": f"{src}__p{pg}__c{chk}",
                "source": src,
                "page": pg,
                "chunk": chk,
                "text": txt,
            })
        source_kind = "portable_gz"
    else:
        con = open_chroma_sqlite_readonly(db_dir)
        if con is not None:
            try:
                rows = con.execute(
                    """
                    SELECT e.embedding_id, m_src.string_value, m_pg.int_value, m_chk.int_value, f.string_value
                    FROM embedding_fulltext_search f
                    JOIN embeddings e ON e.id = f.rowid
                    LEFT JOIN embedding_metadata m_src ON m_src.id = e.id AND m_src.key = 'source'
                    LEFT JOIN embedding_metadata m_pg ON m_pg.id = e.id AND m_pg.key = 'page'
                    LEFT JOIN embedding_metadata m_chk ON m_chk.id = e.id AND m_chk.key = 'chunk'
                    """
                ).fetchall()
                for emb_id, src, pg, chk, txt in rows:
                    if not txt:
                        continue
                    docs.append({
                        "id": str(emb_id or f"{src}__p{pg}__c{chk}"),
                        "source": str(src or "?"),
                        "page": int(pg) if pg is not None else 0,
                        "chunk": int(chk) if chk is not None else 0,
                        "text": str(txt),
                    })
                source_kind = "sqlite"
            finally:
                con.close()

    ref_path = db_dir / "qcpu_instructions_ref.json"
    if ref_path.exists():
        try:
            ref_list = json.loads(ref_path.read_text(encoding="utf-8"))
            for item in ref_list:
                txt = str(item.get("t", "") or "")
                if not txt:
                    continue
                src = str(item.get("s", "MELSEC-Q_Programming_Ref"))
                pg = int(item.get("p", 0) or 0)
                chk = int(item.get("c", 0) or 0)
                docs.append({
                    "id": f"{src}__p{pg}__c{chk}",
                    "source": src,
                    "page": pg,
                    "chunk": chk,
                    "text": txt,
                    "is_curated": True,
                })
            if source_kind == "none":
                source_kind = "curated_ref"
        except Exception:
            pass

    return docs, source_kind


def get_db_stats(db_dir: Path, collection_name: str) -> dict:
    docs, _ = load_portable_corpus(db_dir)
    if not docs:
        return {
            "status": "ok",
            "exists": False,
            "dbDir": str(db_dir),
            "collection": collection_name,
            "chunkCount": 0,
            "sources": [],
        }
    counts: Counter[str] = Counter()
    for d in docs:
        counts[d["source"]] += 1
    sources = [{"source": k, "chunks": v} for k, v in sorted(counts.items())]
    return {
        "status": "ok",
        "exists": True,
        "dbDir": str(db_dir),
        "collection": collection_name,
        "chunkCount": len(docs),
        "sources": sources,
    }


def search_portable_bm25(query: str, db_dir: Path, limit: int = 20) -> list[dict]:
    docs, _ = load_portable_corpus(db_dir)
    if not docs:
        return []

    plc_syms, words = extract_search_tokens(query)
    if not plc_syms and not words:
        return []

    # Build query BM25 token list
    q_tokens: list[str] = []
    for s in plc_syms:
        tok = f"OP:{s}" if s in AMBIGUOUS_ENGLISH_MNEMONICS else s.lower()
        q_tokens.append(tok)
    for w in words:
        for sub in _tokenize_for_bm25(w):
            q_tokens.append(sub)
    q_tokens = list(dict.fromkeys(q_tokens))

    n_docs = len(docs)
    tokenized_docs: list[Counter[str]] = []
    doc_lens: list[int] = []
    df: Counter[str] = Counter()

    for d in docs:
        toks = _tokenize_for_bm25(d["text"])
        tf = Counter(toks)
        tokenized_docs.append(tf)
        doc_lens.append(len(toks))
        for k in tf.keys():
            df[k] += 1

    avgdl = (sum(doc_lens) / n_docs) if n_docs > 0 else 1.0
    k1 = 1.5
    b = 0.75
    delta = 0.5

    q_sym_set = set(plc_syms)
    scored: list[dict] = []

    for idx, d in enumerate(docs):
        text = d["text"]
        tf = tokenized_docs[idx]
        dl = doc_lens[idx]
        norm = 1.0 - b + b * (dl / avgdl)

        bm25 = 0.0
        for qt in q_tokens:
            f = tf.get(qt, 0)
            if f <= 0:
                continue
            df_t = df.get(qt, 0)
            idf = math.log(1.0 + (n_docs - df_t + 0.5) / (df_t + 0.5))
            bm25 += idf * (((f * (k1 + 1.0)) / (f + k1 * norm)) + delta)

        sym_bonus = 0.0
        matched_syms = 0
        for s in plc_syms:
            cnt = _has_plc_mnemonic(text, s)
            if cnt > 0:
                matched_syms += 1
                sym_bonus += 4.0 + min(3.0, cnt * 0.5)
                # Heading bonus if mnemonic appears in markdown header or bracketed spec
                if re.search(rf"(?:^|\n)\s*(?:#+.*|\[[^\]]*)\b{re.escape(s)}\b", text):
                    sym_bonus += 2.5

        pair_bonus = 0.0
        for trigger_set, companion_set in PAIRED_INSTRUCTION_GROUPS:
            if q_sym_set & trigger_set:
                hits_comp = sum(1 for c in companion_set if _has_plc_mnemonic(text, c) > 0)
                if hits_comp >= 2:
                    pair_bonus += 2.5 * hits_comp

        phrase_bonus = 0.0
        lower_t = text.lower()
        for w in words:
            if " " in w and w.lower() in lower_t:
                phrase_bonus += 3.5

        total_score = bm25 + sym_bonus + pair_bonus + phrase_bonus
        if total_score <= 0:
            continue

        if d.get("is_curated") and (matched_syms > 0 or bm25 > 0):
            total_score *= 1.15
        if is_toc_chunk(text):
            total_score *= 0.15

        scored.append({
            "id": d["id"],
            "source": d["source"],
            "page": d["page"],
            "chunk": d["chunk"],
            "kw_score": total_score,
            "text": text,
        })

    scored.sort(key=lambda x: (-x["kw_score"], x["source"], x["page"], x["chunk"]))
    return scored[:limit]


def search_manuals_detailed(
    query: str,
    db_dir: Path,
    collection_name: str,
    embed_model: str,
    top_k: int,
) -> dict:
    kw_hits = search_portable_bm25(query, db_dir, limit=max(top_k * 4, 24))
    vec_hits: list[dict] = []
    vec_error: str | None = None

    if (db_dir / "chroma.sqlite3").exists():
        try:
            import chromadb
            import ollama

            client = chromadb.PersistentClient(path=str(db_dir))
            collection = client.get_collection(name=collection_name)
            vec_resp = ollama.embed(model=embed_model, input=[query])
            embeddings = vec_resp.get("embeddings") if isinstance(vec_resp, dict) else getattr(vec_resp, "embeddings", None)
            if not embeddings:
                raise RuntimeError(f"Ollama embed failed for model '{embed_model}'")

            n_res = max(top_k * 3, 15)
            res = collection.query(
                query_embeddings=[list(embeddings[0])],
                n_results=n_res,
                include=["documents", "metadatas", "distances"],
            )
            ids = (res.get("ids") or [[]])[0]
            docs = (res.get("documents") or [[]])[0]
            metas = (res.get("metadatas") or [[]])[0]
            dists = (res.get("distances") or [[]])[0]

            for cid, doc, meta, dist in zip(ids, docs, metas, dists):
                m = meta or {}
                vec_hits.append({
                    "id": str(cid),
                    "source": str(m.get("source", "?")),
                    "page": m.get("page", "?"),
                    "chunk": m.get("chunk", 0),
                    "vec_score": round(1.0 - float(dist), 4),
                    "text": doc,
                })
        except Exception as ex:
            vec_error = str(ex)

    # Reciprocal Rank Fusion (RRF) when vector hits exist; pure normalized BM25+ otherwise
    merged: dict[str, dict] = {}
    rrf_k = 30.0
    max_kw = kw_hits[0]["kw_score"] if kw_hits else 1.0
    for rank, item in enumerate(vec_hits):
        key = item["id"]
        entry = merged.setdefault(key, {**item, "rrf": 0.0, "score": item["vec_score"]})
        entry["rrf"] += 1.0 / (rrf_k + rank + 1)
        entry["score"] = item["vec_score"]

    for rank, item in enumerate(kw_hits):
        key = item["id"]
        norm_score = round(min(0.99, item["kw_score"] / max(max_kw, 1.0)), 4)
        if key not in merged:
            merged[key] = {**item, "rrf": 0.0, "score": norm_score}
        merged[key]["rrf"] += 1.25 / (rrf_k + rank + 1)

    for entry in merged.values():
        if is_toc_chunk(entry.get("text", "")):
            entry["rrf"] *= 0.2
            entry["score"] = round(float(entry.get("score", 0.0)) * 0.2, 4)

    ranked = sorted(merged.values(), key=lambda x: (-x["rrf"], -x["score"]))[:top_k]
    final_hits = [
        {
            "source": h["source"],
            "page": h["page"],
            "chunk": h.get("chunk", 0),
            "score": round(float(h.get("score", 0.0)), 4),
            "text": h["text"],
        }
        for h in ranked
    ]
    mode = "hybrid" if vec_hits else "bm25_plus"
    return {
        "status": "ok",
        "mode": mode,
        "dbDir": str(db_dir),
        "collection": collection_name,
        "embedModel": embed_model,
        "hits": final_hits,
        "error": None if final_hits else vec_error,
    }


def search_manuals(
    query: str,
    db_dir: Path,
    collection_name: str,
    embed_model: str,
    top_k: int,
) -> list[dict]:
    return search_manuals_detailed(query, db_dir, collection_name, embed_model, top_k).get("hits", [])


def call_gemini(prompt: str, model: str, api_key: str) -> str:
    from google import genai
    from google.genai import types

    client = genai.Client(api_key=api_key)
    resp = client.models.generate_content(
        model=model,
        contents=prompt,
        config=types.GenerateContentConfig(
            system_instruction=SYSTEM_PROMPT,
            temperature=0.2,
        ),
    )
    return (resp.text or "").strip()


def call_ollama(prompt: str, model: str) -> str:
    import ollama

    resp = ollama.chat(
        model=model,
        messages=[
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": prompt},
        ],
    )
    if isinstance(resp, dict):
        return (resp.get("message") or {}).get("content", "").strip()
    return str(getattr(getattr(resp, "message", None), "content", "")).strip()


def run_query(question: str, args: argparse.Namespace) -> None:
    if args.json:
        detailed = search_manuals_detailed(
            query=question,
            db_dir=args.db_dir,
            collection_name=args.collection,
            embed_model=args.embed_model,
            top_k=args.top_k,
        )
        print(json.dumps(detailed, ensure_ascii=False))
        return

    hits = search_manuals(
        query=question,
        db_dir=args.db_dir,
        collection_name=args.collection,
        embed_model=args.embed_model,
        top_k=args.top_k,
    )

    if not hits:
        print("[WARN] 검색된 매뉴얼 청크가 없습니다.")
        return

    print("\n--- [매뉴얼 검색 결과] ---")
    context_blocks = []
    for i, h in enumerate(hits, start=1):
        print(f"  {i}. {h['source']} (p.{h['page']}) | 점수: {h['score']}")
        context_blocks.append(f"### 출처 {i}: {h['source']} p.{h['page']}\n{h['text']}")

    if args.search_only:
        print("\n--- [본문 발췌] ---")
        for b in context_blocks:
            print(b[:700] + ("\n...(이하 생략)..." if len(b) > 700 else ""))
            print("-" * 40)
        return

    full_prompt = (
        "### [참고 매뉴얼 발췌]\n"
        + "\n\n".join(context_blocks)
        + f"\n\n### [질문 / 요청]\n{question}"
    )

    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    backend = args.backend
    if backend == "auto":
        backend = "gemini" if api_key else "ollama"

    answer = ""
    if backend == "gemini":
        if not api_key:
            print("[ERROR] GEMINI_API_KEY가 설정되지 않았습니다. (.env 또는 --backend ollama 사용)", file=sys.stderr)
            return
        try:
            print(f"\n[LLM] Gemini API ({args.gemini_model}) 호출 중...")
            answer = call_gemini(full_prompt, args.gemini_model, api_key)
        except Exception as ex:
            print(f"[WARN] Gemini 호출 실패({ex}) -> 로컬 Ollama ({args.ollama_model})로 전환합니다.")
            answer = call_ollama(full_prompt, args.ollama_model)
    else:
        print(f"\n[LLM] 로컬 Ollama ({args.ollama_model}) 호출 중...")
        answer = call_ollama(full_prompt, args.ollama_model)

    print("\n=== [답변] ===")
    print(answer)


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    load_env_files()
    parser = argparse.ArgumentParser(description="Ask GX Works2 questions using portable BM25+ / ChromaDB + Gemini/Ollama.")
    parser.add_argument("question", nargs="?", default=None, help="질문 또는 회로 설계 요청 (비우면 대화형 모드)")
    parser.add_argument("--db-dir", type=Path, default=DEFAULT_DB_DIR, help="RAG DB 폴더 경로")
    parser.add_argument("--collection", default="gx2_manuals", help="ChromaDB 컬렉션 이름")
    parser.add_argument("--top-k", type=int, default=5, help="검색할 매뉴얼 청크 개수")
    parser.add_argument("--embed-model", default="bge-m3", help="Ollama 임베딩 모델명")
    parser.add_argument("--backend", choices=["auto", "gemini", "ollama"], default="auto", help="LLM 백엔드")
    parser.add_argument("--gemini-model", default=os.getenv("GEMINI_MODEL", "gemini-2.5-flash"), help="Gemini API 모델명")
    parser.add_argument("--ollama-model", default=os.getenv("OLLAMA_MODEL", "gemma4:e4b"), help="로컬 Ollama LLM 모델명")
    parser.add_argument("--search-only", action="store_true", help="LLM 호출 없이 DB 검색 결과만 확인")
    parser.add_argument("--json", action="store_true", help="검색/상태 결과를 JSON으로 출력 (--search-only / --stats와 함께 사용)")
    parser.add_argument("--stats", action="store_true", help="rag_db 통계(청크 수·문서 목록)를 출력")
    args = parser.parse_args()

    if args.stats:
        stats = get_db_stats(args.db_dir, args.collection)
        if args.json:
            print(json.dumps(stats, ensure_ascii=False))
        else:
            print(stats)
        return 0 if stats.get("exists") else 1

    has_any_store = args.db_dir.exists() and any(
        (args.db_dir / fn).exists()
        for fn in ("manual_corpus.json.gz", "qcpu_instructions_ref.json", "chroma.sqlite3")
    )
    if not has_any_store:
        if args.json:
            print(json.dumps({"status": "error", "error": f"RAG 데이터 파일이 없습니다: {args.db_dir}", "hits": []}, ensure_ascii=False))
        else:
            print(f"[ERROR] RAG 데이터 파일이 없습니다: {args.db_dir}", file=sys.stderr)
        return 1

    if args.question:
        run_query(args.question, args)
        return 0

    print("GX-Bridge 매뉴얼 RAG CLI (종료: exit / quit)")
    while True:
        try:
            q = input("\n질문> ").strip()
        except (EOFError, KeyboardInterrupt):
            break
        if not q or q.lower() in {"exit", "quit", "q"}:
            break
        run_query(q, args)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
