# GX-Bridge Studio 향후 고도화 계획서 (ROADMAP)

본 문서는 GX Works2와 **GX-Bridge Studio** 간의 역할을 명확히 분리하고, AI 설계·사전 검증·실기 진단 역량을 극대화하기 위한 단계별 로드맵입니다.

---

## 1. 역할 경계표: 브릿지 담당 vs GX Works2 직접 작업

| 영역 | GX-Bridge Studio (브릿지 전담) | 반드시 GX Works2에서 직접 수행 |
|---|---|---|
| **로직 설계 · 코딩** | 공정 조건·사양서 기반 다중 POU / FB / 코멘트 / 글로벌·로컬 라벨 자동 생성 | `F4 (변환)` 최종 컴파일 및 CPU 기종별 명령어 지원 여부 검증 |
| **사전 검증 · 디버깅** | 가상 설비(실린더·센서) 폐루프 시뮬레이션, 실시간 도통, 타임차트, AI 시퀀스 PASS/FAIL | 실기 스캔타임/워치독 측정, 고속 인터럽트·정주기 정밀 타이밍 검증 |
| **하드웨어 · 파라미터** | *(직접 설정 파일 수정 불가)* → **AI가 정확한 설정값·주의사항 체크리스트 생성** | **PLC 파라미터**(CPU 기종, I/O 할당 슬롯·선두 X/Y, 래치 영역, 타이머 시한), **인텔리전트 모듈 설정**(QD75, Q64AD/DA, CC-Link, 시리얼 통신) |
| **실기 PLC 연결** | **MC Protocol (SLMP 3E)** 기반 실시간 I/O·도통 모니터, 타임차트, `D` 레지스터 백업, `SD0` 알람 AI 진단 | **PLC 쓰기(다운로드)**, **런중 수정(Online Change)**, CPU RUN/STOP·리셋, `.gxw` 프로젝트 원본 보관 |

> **안전 원칙**: 프로그램 쓰기(다운로드) 및 런중 수정은 설비 안전과 정합성을 위해 항상 GX Works2에서 직접 수행하며, 브릿지는 읽기·진단·사전 검증·임포트 패키지 생성에 집중합니다.

---

## 2. 단계별 구현 로드맵

### Phase 1 — 🎯 원스톱 AI 설계 + GX2 수동 작업 체크리스트 카드
- 전용 설계 모드(`🏭 설비 조건 설계`)에서 공정 조건·입출력·사용 CPU/모듈 정보(예: `Q03UDE`, `QD75`, `Q64AD`)를 입력하면 AI가 아래 **4단 결과**를 표준 포맷으로 생성:
  1. **즉시 반영용 PLC IL 코드** (` ```plc ` → 1클릭 래더/CSV 반영)
  2. **자동 검증 시나리오** (` ```json ` → 1클릭 시뮬레이터 PASS/FAIL 실행)
  3. **가상 설비(Virtual Plant) 링크 규칙** (구동 출력 → 지연 센서 자동 매핑)
  4. **🛠️ GX Works2 수동 작업 체크리스트 카드**: 브릿지가 대신할 수 없는 작업(PLC 파라미터 슬롯/선두 번지, 래치 범위, 인텔리전트 모듈 버퍼메모리 `U0\G...`, CSV 임포트 순서, 하드웨어 비상정지 배선)을 체크박스 리스트로 분리 제공

### Phase 2 — 🔍 크로스 레퍼런스 & 정적 안전 검사기 (이중 코일·미할당 탐지)
- 전체 POU에 걸쳐 **이중 코일(`OUT` 중복 사용)**, **자기유지 해제 조건 누락 의심 렁**, **접점은 있으나 출력이 없는 미구동 디바이스**, **코멘트/라벨 누락 디바이스**를 0.1초 내에 분석해 경고 표로 제공
- **디바이스별 Cross-Reference(크로스 레퍼런스)** 팝업: 특정 `Y`/`M`/`D`/`T`/`C`가 어느 POU 몇 번째 줄에서 읽기(접점) 또는 쓰기(코일/MOV) 되는지 목록 표시 및 클릭 점프

### Phase 3 — 📚 로컬 공식 문서 RAG + 멀티 엔진 LLM · 보안 샌드박스 자가검증 에이전트 *(구현 완료 ✅)*
- **공식 지식팩(`rag_db/`) 연동**:
  - 로컬 ChromaDB 영구 저장소(`rag_db/`, 컬렉션 `gx2_manuals`, Ollama `bge-m3:latest`, 5종 공식 매뉴얼 **3,728 청크**) 직접 연동
  - 질문과 관련된 공식 스펙 Top-K 청크를 벡터 유사도 + SQLite FTS5/키워드 RRF 하이브리드로 검색해 `<manual_reference_data>` 비신뢰 참조 태그로 정밀 주입하고 응답 하단에 페이지 인용 배지(`📖 sh080779engq.pdf p.869`) 표시
- **멀티 엔진 LLM 통합 (`Program.cs` 브릿지)**:
  1. `Antigravity CLI (agy)`
  2. `Gemini REST API`
  3. `OpenAI 호환 API` (OpenAI / OpenRouter / Groq / vLLM 등)
  4. `로컬 LLM 서버` (Ollama `/api/chat` + LM Studio `/v1/chat/completions`) — 엔진 전환 시 활성 모델 동적 조회 및 엔진별 모델 설정 보존
- **보안 샌드박스 & 자가검증 도구 루프 (`WorkspacePathGuard`)**:
  - `project.json`, `pou/*.il`, `sim/*.json`만 허용하는 화이트리스트 기반 파일 쓰기·경로 탈출(`..`, 드라이브 루트, 심볼릭 링크) 차단 + `agy` 실행 전후 핵심 소스(`Program.cs`, `plc_ladder_bridge.html`, `rag/ask.py`, `scripts/verify_project.js`) SHA-256 무결성 검증 및 자동 복구
  - API·로컬 엔진용 4종 도구 호출(`search_manuals`, `read_project_file`, `write_project_file`, `run_verify_project`) + 미지원 소형 모델용 JSON 번들 파서 및 최대 2회 `verify_project.js` 자가 수정 루프 지원

### Phase 4 — 🔌 실기 PLC 이더넷 연결 (MC Protocol / SLMP 3E Binary)
- `.NET 8` 기본 TCP 소켓만으로 MX Component 등 별도 라이선스 없이 Q시리즈 내장 이더넷(QnUDE/QnUDV) 또는 QJ71E71 모듈과 직접 통신
- **기본 읽기 전용 안전 모드**:
  - `시뮬레이션` ↔ `실기 모니터` 전환 시 상단 래더 도면 도통 표시와 SVG 타임차트가 실기 PLC 값으로 동작
  - 공정 파라미터/티칭용 `D`/`R`/`ZR` 레지스터 범위 지정 CSV 백업 및 변경 전후 Diff 비교
  - 실기 이상 정지 시 `SD0` 에러코드 및 ON 알람 코일을 AI 챗봇에 원클릭 전송해 원인·조치 가이드 제안
- *(선택)* 강제 I/O 쓰기 기능은 명시적 **안전 잠금 해제(Confirm)** 상태에서만 허용

### Phase 5 — 📦 GX Works2 전체 POU 일괄 임포트 패키지 내보내기
- 현재 POU별 개별 다운로드를 넘어, 버튼 1회 클릭으로 프로젝트 전체 POU(`*_PROGRAM_IL.csv`), `COMMENTS.csv`, `LABELS.csv`, `GX2_수동작업_체크리스트.md`를 `exports/<프로젝트명>/` 폴더 또는 ZIP 패키지로 일괄 생성
