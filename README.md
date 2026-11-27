# GX-Bridge Studio (GX Works2 CSV · PLC Simulator · Local RAG)

<p align="center">
  <img src="https://img.shields.io/badge/Bridge_Server-.NET_8_(C%23)-512BD4?style=flat-square&logo=dotnet&logoColor=white" alt=".NET 8" />
  <img src="https://img.shields.io/badge/Frontend_%2F_Sim-HTML5_%C2%B7_Vanilla_JS-F7DF1E?style=flat-square&logo=javascript&logoColor=black" alt="JavaScript" />
  <img src="https://img.shields.io/badge/3D_Renderer-Three.js-000000?style=flat-square&logo=threedotjs&logoColor=white" alt="Three.js" />
  <img src="https://img.shields.io/badge/Physics-Jolt_WASM-0EA5E9?style=flat-square" alt="Jolt Physics WASM" />
  <img src="https://img.shields.io/badge/PLC_Link-Modbus_TCP-2563EB?style=flat-square" alt="Modbus TCP" />
  <img src="https://img.shields.io/badge/Verifier-Node.js-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js" />
  <img src="https://img.shields.io/badge/RAG_Runtime-Python_3.11-3776AB?style=flat-square&logo=python&logoColor=white" alt="Python 3.11" />
  <br />
  <img src="https://img.shields.io/badge/Vector_DB-ChromaDB_(3%2C728_Chunks)-FF6F00?style=flat-square" alt="ChromaDB" />
  <img src="https://img.shields.io/badge/Local_Embedding-Ollama_(bge--m3)-000000?style=flat-square&logo=ollama&logoColor=white" alt="Ollama bge-m3" />
  <img src="https://img.shields.io/badge/LLM-Gemini_API_%C2%B7_Ollama-8E75B2?style=flat-square&logo=googlegemini&logoColor=white" alt="Gemini & Ollama" />
  <img src="https://img.shields.io/badge/Platform-Windows_(GX_Works2)-0078D6?style=flat-square" alt="Windows" />
  <img src="https://img.shields.io/badge/License-All_Rights_Reserved-DC2626?style=flat-square" alt="All Rights Reserved" />
</p>

> **Author**: `hwnkue10-arch` · [GitHub Repository](https://github.com/hwnkue10-arch/GXClipboardBridge)

Mitsubishi **GX Works2**용 **공식 CSV 이식**, **멀티-POU 래더·CSV 스튜디오**, **가상 설비 기반 PLC 스캔 시뮬레이터**, 그리고 **로컬 매뉴얼 RAG CLI 파이프라인**을 하나로 묶은 통합 개발/검증 도구입니다.

---

## 1. 주요 기능
- **GX Works2 공식 CSV 브릿지 & 제어문 래더 UI**:
  - GX Works2 `[편집 ➔ CSV 파일에서 읽기/쓰기]` 포맷과 호환되는 IL/래더 CSV 생성, 파싱, 멀티-POU 일괄 내보내기 지원
  - **제어문 시각화 지원**: `MC`/`MCR`(중첩 네스트 레일·OFF 구간 음영), `CJ`/`CJP`/`SCJ`/`JMP`(점프 박스 클릭 시 대상 `P` 포인터 점프), `CALL`/`CALLP`/`FEND`/`SRET`(서브루틴 구분선), `FOR`/`NEXT`/`BREAK`(루프 표시) 및 빠른 삽입 툴바 제공
- **워크스페이스 기반 AI 챗봇 스튜디오**:
  - I/O 리스트(`.csv`, `.txt`), 사양서(`.pdf`), 도면 이미지(`.png`, `.jpg`) 첨부 및 범용 AI CLI(`claude`, `codex`, `opencode`, `gemini`, `copilot`, `aider`, `qwen`, `agy`, `custom`) · 외부 API · 로컬 LLM 멀티 엔진 연동
  - 수정 요청 시 전체 덮어쓰기 대신 변경된 POU·영역만 반영하는 **부분 수정(Partial Diff) 동기화**
- **브라우저 내장 PLC 시뮬레이터 & 헤드리스 검증**:
  - 스캔 사이클 기반 접점/코일/타이머/카운터/워드(`D`) 및 제어문(`MC/MCR`, `CJ/CJP/SCJ/JMP`, `CALL/FEND/SRET`, `FOR/NEXT/BREAK`) 시뮬레이션
  - 가상 설비(`cylinder`, `delay_link`, `analog_ramp`) 자동 반응 및 `scripts/verify_project.js`를 통한 CLI 자동 검증
- **모델 불필요 내장 RAG + 선택적 하이브리드 확장 (`rag_db/`, `rag/`)**:
  - **별도 임베딩 모델(`bge-m3`)·Ollama·ChromaDB 없이**도 `rag_db/manual_corpus.json.gz` + `rag_db/qcpu_instructions_ref.json`을 내장 C# / Python 표준 라이브러리 **한·영 BM25+ 엔진**으로 즉시 검색(`builtin_bm25_plus`)
  - 로컬 Ollama(`bge-m3`) + ChromaDB가 설치된 환경에서는 자동으로 벡터+키워드 **하이브리드 RRF(`hybrid`)** 모드로 업그레이드
  - 무료 Gemini API 또는 100% 오프라인 로컬 Ollama LLM(`gemma4:e4b`, `llama3` 등)으로 매뉴얼 근거 기반 질의응답 및 자동 폴백 지원

---

## 2. 기술 스택 (Tech Stack)
| 영역 | 기술 / 도구 |
| --- | --- |
| **브릿지 · 외부 연동 서버** | C# / .NET 8 (`net8.0-windows`, `HttpListener`, 내장 `Modbus TCP` Client/Server) |
| **웹 UI · 뷰어** | Vanilla HTML5 / CSS / JavaScript (12칸 래더, FBD 에디터 `plc_fbd_editor.js`, 2D SVG SCADA) |
| **3D 시각화 · 물리 엔진** | `Three.js` (`OrbitControls`, `CSS2DRenderer`, PMREM IBL · 오프라인 번들), `Jolt Physics WASM` (`Open-Industry-Project` 기반 강체·벨트 물리 커널) |
| **시뮬레이터 · 검증** | JavaScript (`plc_simulator.js`, `plc_sim_ui.js`), Node.js (`scripts/verify_project.js`) |
| **AI 에이전트 · RAG** | 범용 AI CLI 연동(`claude`, `codex`, `opencode`, `gemini`, `copilot`, `aider`, `qwen`, `agy`, `custom`), 외부 API, 로컬 LLM, Python 3.11+, `PyMuPDF4LLM`, `ChromaDB` (Persistent, Cosine), C#/Python 내장 BM25+ |
| **임베딩 · LLM · 로깅** | Ollama (`bge-m3`, `gemma4:e4b`), Google GenAI SDK (`google-genai`), `python-dotenv`, SQLite(Python 연동 이력 선택 로깅) |

---

## 3. 프로젝트 구조
- [run_bridge.bat](run_bridge.bat) — 원클릭 실행 스크립트 (`.NET` 서버 실행 및 `http://127.0.0.1:18080/` 오픈)
- [Program.cs](Program.cs) / [GXClipboardBridge.csproj](GXClipboardBridge.csproj) — .NET 8 로컬 HTTP 브릿지 서버 (`/ai/*`, `/csv/*`, `/workspace/*`)
- [plc_ladder_bridge.html](plc_ladder_bridge.html) — 래더 다이어그램 뷰어, CSV 테이블 뷰어, AI 챗봇 스튜디오 UI
- [plc_simulator.js](plc_simulator.js) / [plc_sim_ui.js](plc_sim_ui.js) — PLC 스캔 시뮬레이터 엔진 및 가상 설비 UI
- [scripts/verify_project.js](scripts/verify_project.js) — Node.js 기반 헤드리스 프로젝트/시나리오 검증 스크립트
- [rag/embed.py](rag/embed.py) — `공식문서/` 내 PDF를 파싱·청킹하여 `rag_db/`(ChromaDB)에 임베딩
- [rag/ask.py](rag/ask.py) — 벡터 검색(`--search-only`) 및 Gemini / Ollama 질의응답 CLI
- [rag/.env.example](rag/.env.example) / [rag/requirements.txt](rag/requirements.txt) — RAG 환경변수 템플릿 및 Python 의존성 목록

---

## 4. 설치 및 사용 방법

### A. GX-Bridge Studio (브릿지 & 시뮬레이터)
1. [.NET 8 SDK(Windows)](https://dotnet.microsoft.com/)가 설치된 상태에서 **`run_bridge.bat`**을 실행합니다.
2. 브라우저에서 **`http://127.0.0.1:18080/`** 화면이 열리면 챗봇, 래더/CSV 뷰어, 시뮬레이터를 사용할 수 있습니다.
3. 생성된 래더는 **GX2 CSV 내보내기** 후 GX Works2의 **`[편집 ➔ CSV 파일에서 읽기]`**로 이식합니다.

### B. AI CLI 에이전트 연결 방법
챗봇은 특정 벤더 CLI에 고정되어 있지 않으며, 실제 실행 파일 및 버전 응답(`--version`)이 확인되지 않으면 로컬 LLM과 동일하게 **`CLI 미연결`** 상태를 표시합니다. (외부 CLI 인증/로그인은 각 CLI 도구에서 미리 완료되어 있어야 합니다.)

#### 1) 지원 CLI 목록
| 공급자 ID | 대상 CLI | 비고 |
| --- | --- | --- |
| `claude` | Claude Code CLI | `claude` |
| `codex` | OpenAI Codex CLI | `codex` |
| `opencode` | OpenCode CLI | `opencode` (설치 시 모델 목록 실시간 조회) |
| `gemini` | Gemini CLI | `gemini` |
| `copilot` | GitHub Copilot CLI | `copilot` |
| `aider` | Aider CLI | `aider` |
| `qwen` | Qwen Code CLI | `qwen` |
| `agy` | Antigravity CLI | `agy` |
| `custom` | 사용자 지정 CLI / 임의 명령어 | `PATH` 명령어 또는 `.exe`/`.cmd`/`.bat` 경로 + 인자 템플릿 지정 |
| `auto` / `none` | 자동 감지 / 연결 해제 | `auto` 시 연결 가능한 CLI가 없으면 `none`(`미연결`) 유지 |

#### 2) UI에서 연결하기 (권장)
1. 챗봇 상단 엔진 드롭다운에서 **`CLI 에이전트`**를 선택합니다.
2. 바로 옆 **CLI 선택 드롭다운**에서 원하는 CLI(`claude`, `codex`, `opencode`, `custom` 등)를 바로 고르거나, 챗봇 우측 상단 **`⚙️`** 버튼을 눌러 설정 창을 엽니다.
3. 설정 창에서 **`1. 범용 AI CLI`** → **CLI 공급자 선택**을 고릅니다.
4. `PATH`나 기본 경로(`AppData\Roaming\npm`, `%USERPROFILE%\.local\bin` 등)에서 자동 탐색되지 않거나 **`custom`** CLI를 쓰는 경우:
   - **CLI 명령어 또는 실행 파일 경로** 입력란에 명령어 또는 전체 경로를 입력합니다. (예: `opencode`, `claude`, `C:\Users\사용자\AppData\Roaming\npm\claude.cmd`)
   - (`custom` 선택 시) 필요하면 **Custom CLI 인자 템플릿**에 플레이스홀더(`{model}`, `{project_dir}`, `{attach_dir}`, `{prompt_file}`, `{prompt}`)를 입력합니다. 템플릿을 비워두면 프롬프트를 표준입력(`stdin`)으로 전달합니다.
5. **`🔌 연결 확인`** 버튼을 눌러 **`✅ ... CLI 연결됨`**과 버전이 확인되면 **저장**을 누릅니다.

#### 3) 챗봇 명령어로 빠른 전환 / 상태 확인
챗봇 입력창에 아래 명령어를 바로 입력해 CLI를 전환하거나 연결 상태를 점검할 수 있습니다.
```text
!cli                # 현재 CLI 연결 상태(연결됨/미연결, 버전) 및 설치 감지 현황 조회
!cli claude         # Claude Code CLI로 전환
!cli codex          # OpenAI Codex CLI로 전환
!cli opencode       # OpenCode CLI로 전환
!cli custom         # 사용자 지정 CLI로 전환
!cli auto           # 연결 가능한 CLI 자동 감지 모드로 전환
!cli none           # CLI 연결 해제
!engine api         # 외부 API 엔진으로 전환 (로컬 LLM은 !engine local)
```

### C. 매뉴얼 RAG CLI (`rag/` — 모델 없이 즉시 검색 가능)
저장소에 포함된 `rag_db/manual_corpus.json.gz` + `rag_db/qcpu_instructions_ref.json` 덕분에 **Ollama, `bge-m3`, `chromadb`, `.venv` 설치 없이** 바로 검색할 수 있습니다.
```powershell
# 순수 Python 표준 라이브러리만으로 매뉴얼 검색 확인 (모델 불필요)
python rag\ask.py --stats --json
python rag\ask.py "마스터 컨트롤 MC MCR 네스트 사용법" --search-only --top-k 3
python rag\ask.py "반복문 FOR NEXT BREAK" --search-only --top-k 3
```

*(선택) 새 PDF를 추가 임베딩하거나 벡터 하이브리드(`hybrid`) 모드를 쓰고 싶을 때만 아래를 진행하세요:*
1. **가상환경 및 패키지 설치**:
   ```powershell
   python -m venv .venv
   .\.venv\Scripts\python.exe -m pip install -r rag\requirements.txt
   ```
2. **Ollama 임베딩 모델 준비**:
   ```powershell
   ollama pull bge-m3
   # 완전 오프라인 LLM까지 사용할 경우 (선택)
   ollama pull gemma4:e4b
   ```
3. **공식 매뉴얼 PDF 임베딩** (`공식문서/` 폴더에 PDF 배치 후 최초 1회 실행 — 완료 시 `manual_corpus.json.gz`도 자동 갱신):
   ```powershell
   .\.venv\Scripts\python.exe rag\embed.py
   ```
4. **환경변수 설정 (선택 — 무료 Gemini API 사용 시)**:
   - `rag\.env.example`을 `rag\.env`로 복사한 뒤 `GEMINI_API_KEY`를 입력합니다. (미설정 시 로컬 Ollama로 자동 폴백)
5. **터미널에서 질문하기**:
   ```powershell
   # 단발 질문 (Gemini 우선, 실패 시 Ollama 자동 전환)
   .\.venv\Scripts\python.exe rag\ask.py "X0 누르면 3초 뒤 Y0 켜지는 래더 코드"

   # 100% 로컬 Ollama 강제 실행
   .\.venv\Scripts\python.exe rag\ask.py "자기유지 회로 예시" --backend ollama

   # 대화형 CLI 모드
   .\.venv\Scripts\python.exe rag\ask.py
   ```

---

## 5. 라이선스 및 저작권 (License)
- **Copyright (c) 2026 `hwnkue10-arch`. All Rights Reserved.** ([LICENSE](LICENSE))
- 본 저장소의 소스 코드는 **열람 및 개인 참고용**으로만 공개되며, 저작권자의 사전 서면 허가 없는 **상업적 이용, 수정 및 파생물 배포, 무단 재배포**를 금지합니다.
- 매뉴얼 PDF 원본(`공식문서/`) 및 로컬 생성 벡터 DB(`rag_db/`), API 키(`.env`)는 저작권·보안·용량상의 이유로 저장소에 포함되지 않으며, 각 서드파티 라이브러리(`Three.js`, `jolt-physics`, `PyMuPDF4LLM`, `ChromaDB`, `Ollama`, `bge-m3`, `google-genai` 등)는 해당 프로젝트의 라이선스를 따릅니다.
