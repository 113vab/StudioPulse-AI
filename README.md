# StudioPulse AI

> **Streaming Quality Intelligence & Investigation Platform**
> 
> *“Evidence-backed streaming QoE investigation platform that turns performance signals into actionable investigation paths.”*

---

## Target Full-Stack Architecture

```
ITU-T P.1203 Open Dataset
        ↓
ClickHouse Cloud Database
        ↓
Real Analytical Queries (SQL)
        ↓
Serverless Backend API (/api/*)
        ↓
Gemini AI Investigation Layer (Google Cloud AI)
        ↓
Evidence-Backed Response
        ↓
StudioPulse React Dashboard
```

---

## Overview

**StudioPulse AI** is an intelligent Streaming Quality of Experience (QoE) investigation platform designed to analyze standardized HAS streaming session data and identify factors affecting viewer engagement and streaming quality. 

Rather than functioning as a passive metrics dashboard, StudioPulse AI transforms streaming performance signals into a structured, evidence-backed investigation workflow powered by **ClickHouse Cloud** for real-time analytical SQL queries and **Google Gemini AI** for evidence-based natural language investigation synthesis.

---

## Core Workflow

```
DATA (ClickHouse) ➔ SIGNAL DETECTION ➔ CALCULATED STATS ➔ GEMINI INVESTIGATION ➔ EVIDENCE-BACKED RESPONSE
```

1. **DATA (ClickHouse):** Standardized HAS QoE test profiles stored in ClickHouse Cloud (`p1203_profiles` table).
2. **SIGNAL DETECTION & CALCULATED STATS:** Server-side SQL aggregations calculating dataset baselines ($\mu = 3.71$ MOS), minimum/maximum MOS, stall durations, and context comparisons (Mobile vs PC).
3. **GEMINI INVESTIGATION LAYER:** Google Gemini AI (`gemini-1.5-flash`) executing server-side to synthesize structured evidence payloads into cautious, evidence-backed investigation directions.
4. **EVIDENCE-BACKED RESPONSE:** Copilot and Autonomous Investigator delivering structured interpretations distinguishing `OBSERVED DATA`, `CALCULATED ANALYSIS`, and `ANALYTICAL INTERPRETATION`.
5. **RECOMMENDED ACTION:** Prioritized engineering remediation roadmap with transparent evidence strength scores.

---

## Key Features

- **Real ClickHouse Cloud Database Integration:** Serverless backend queries executing real SQL aggregations (`avg(subjective_mos)`, stall duration breakdown, mobile vs PC context comparison).
- **Google Gemini AI Investigation Layer:** Live AI synthesis via `@google/generative-ai` SDK (`gemini-1.5-flash`) consuming structured evidence payloads and outputting cautious technical investigation directions.
- **Streaming QoE Analytics & Intelligence Layer:** Real-time Quality Health Score calculation ($78.4 / 100$) derived from subjective ratings, stall penalties, and bitrate efficiency.
- **Statistical Baseline Comparison:** Z-score anomaly evaluation comparing profile metrics against calculated dataset means ($\mu = 3.71$, $\sigma = 0.98$).
- **StudioPulse Copilot (`/api/copilot`):** Interactive AI copilot executing server-side ClickHouse queries and Gemini natural language synthesis.
- **Profile Investigation Drawer:** Deep-dive modal revealing exact source data, baseline comparison, variance, evidence, and next steps for every test profile.
- **Data Provenance & Integrity Panel:** Dynamic audit logging tracking profile counts, null rates, and provenance tiers.

---

## Environment Setup & Configuration

Create a `.env` file in the root directory (based on `.env.example`):

```env
# ClickHouse Cloud Configuration
CLICKHOUSE_HOST=https://your-clickhouse-host.clickhouse.cloud:8443
CLICKHOUSE_USERNAME=default
CLICKHOUSE_PASSWORD=your_secure_password
CLICKHOUSE_DATABASE=default

# Google Gemini / Google Cloud AI Configuration
GEMINI_API_KEY=your_gemini_api_key
```

> **Security Note:** Environment variables are strictly kept server-side in Vercel Serverless Functions (`/api/*`). Secrets (`CLICKHOUSE_PASSWORD`, `GEMINI_API_KEY`) are never exposed to the client browser.

---

## Graceful Fallback Behavior

If environment variables are unconfigured or missing:
- **ClickHouse:** Falls back to verified dataset baselines with explicit UI indicator: `"Live analytics database is not configured (CLICKHOUSE_HOST missing). Running on verified dataset baseline."`
- **Google Gemini AI:** Falls back to deterministic rule engine with explicit UI indicator: `"Live AI integration is not configured (GEMINI_API_KEY missing). Running on verified deterministic rule engine."`

---

## Data Foundation & Provenance

StudioPulse AI operates strictly on the publicly available **ITU-T P.1203 Open Dataset** as its primary research data foundation.

- **Source Repository:** [https://github.com/itu-p1203/open-dataset](https://github.com/itu-p1203/open-dataset)
- **Dataset Context:** Standardized research dataset created by ITU-T Study Group 12 / TU Ilmenau / Robitza et al. for HTTP Adaptive Streaming Quality of Experience evaluation.

### Data Provenance Categorization

Every metric displayed across the StudioPulse AI interface is explicitly tagged with one of three data provenance tiers:

1. `SOURCE VALUE` — Data loaded directly from the research dataset without modification (e.g. subjective MOS, stall duration, bitrate, resolution).
2. `CALCULATED VALUE` — Metrics computed deterministically by StudioPulse AI from source dataset values (e.g. dataset baseline $\mu = 3.71$, Z-scores, Quality Health Score).
3. `ANALYTICAL INFERENCE` — Evidence-based interpretation generated from comparative statistical analysis (e.g. mobile buffer sensitivity, recommended investigation directions).

### Explicit Analytical Boundaries

StudioPulse AI maintains strict technical honesty:
- **NO** Netflix internal data or claims.
- **NO** fake live production streaming telemetry.
- **NO** real subscriber data.
- **NO** production CDN telemetry.
- **NO** unverified machine learning claims or confirmed infrastructure root causes.

---

## Technology Stack & Backend Serverless API

- **Frontend Framework:** React 18 with TypeScript
- **Build Tool:** Vite 8
- **Database:** ClickHouse Cloud (via `@clickhouse/client`)
- **AI Engine:** Google Gemini AI (via `@google/generative-ai`, `gemini-1.5-flash`)
- **Serverless API:** Vercel Serverless Functions (`@vercel/node`) in `/api/*`:
  - `/api/analytics`: Fetches overall ClickHouse statistics and context comparison.
  - `/api/profiles`: Queries individual or filtered profiles from ClickHouse.
  - `/api/investigate`: Runs 4-step evidence pipeline and Gemini AI investigation.
  - `/api/copilot`: Natural language copilot querying ClickHouse & Gemini.
- **Styling & Theme:** Vanilla CSS & Tailwind CSS (Dark SaaS palette `#080c14` / `#0d1322`)
- **Data Visualization:** Recharts

---

## Local Development Instructions

### Prerequisites
- Node.js (v18 or higher recommended)
- npm or yarn

### Installation
```bash
# Clone the repository
git clone https://github.com/113vab/StudioPulse-AI.git

# Navigate into the project directory
cd StudioPulse-AI

# Install dependencies
npm install
```

### Running Locally
```bash
# Start the Vite development server
npm run dev
```
Open your browser at `http://localhost:5173/` to view the application.

---

## Production Build Verification

```bash
# Execute TypeScript compilation and Vite production build
npm run build
```

The production assets will be generated in the `dist/` directory.

---

## Data Transparency Disclaimer

> *“StudioPulse analytical outputs are derived from the referenced public research dataset and should not be interpreted as live production telemetry.”*

