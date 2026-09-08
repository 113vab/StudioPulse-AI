# StudioPulse AI

> **Streaming Quality Intelligence & Investigation Platform**
> 
> *“Evidence-backed streaming QoE investigation platform that turns performance signals into actionable investigation paths.”*

---

## Overview

**StudioPulse AI** is an intelligent Streaming Quality of Experience (QoE) investigation platform designed to analyze standardized HAS streaming session data and identify factors affecting viewer engagement and streaming quality. 

Rather than functioning as a passive metrics dashboard, StudioPulse AI transforms streaming performance signals into a structured, evidence-backed investigation workflow.

---

## Core Workflow

```
DATA (ITU-T P.1203) ➔ SIGNAL DETECTION ➔ INVESTIGATION ➔ EVIDENCE ➔ RECOMMENDED ACTION
```

1. **DATA:** Standardized HAS QoE test profiles from the ITU-T P.1203 Open Dataset.
2. **SIGNAL DETECTION:** Automated statistical comparative analysis comparing profiles against baselines ($\mu = 3.71$ MOS).
3. **INVESTIGATION:** 6-stage analytical pipeline exploring playback conditions and contextual sensitivity (Mobile vs PC).
4. **EVIDENCE:** Topological evidence graph linking observed deviations to standardized models.
5. **RECOMMENDED ACTION:** Prioritized engineering remediation roadmap with transparent evidence strength scores.

---

## Key Features

- **Streaming QoE Analytics & Intelligence Layer:** Real-time Quality Health Score calculation ($78.4 / 100$) derived from subjective ratings, stall penalties, and bitrate efficiency.
- **Statistical Baseline Comparison:** Z-score anomaly evaluation comparing profile metrics against calculated dataset means ($\mu = 3.71$, $\sigma = 0.98$).
- **Rule-Based Signal Detection:** Automated detection of severe re-buffering stalls and quality degradation signals without claiming unsupported root causes.
- **Intelligent Insights & Evidence Explorer:** Interactive evidence graph connecting signals to network, device, and bitrate parameters.
- **Interactive Analytics Dashboard:** Scatter plots, bubble charts, and correlation models for QoE vs stall duration and bitrate.
- **Profile Investigation Drawer:** Deep-dive modal revealing exact source data, baseline comparison, variance, evidence, and next steps for every test profile.
- **Interactive Demo Walkthrough Mode:** Step-by-step 5-stage walkthrough designed for hackathon demonstration.
- **Data Provenance & Integrity Panel:** Dynamic audit logging tracking profile counts, null rates, and provenance tiers.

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

## Technology Stack

- **Frontend Framework:** React 18 with TypeScript
- **Build Tool:** Vite 8
- **Styling & Theme:** Vanilla CSS & Tailwind CSS (Dark SaaS palette `#080c14` / `#0d1322`)
- **Data Visualization:** Recharts (Scatter plots, bubble charts, bar charts)
- **Icons:** Lucide React

---

## Application Structure & Views

- **Command Center:** Executive briefing, KPI overview, *Why StudioPulse?* workflow card, *How It Works* interactive pipeline, primary outlier signal highlights, and Playback Profile Explorer table.
- **Signals & Incidents:** Detected quality degradation signals sorted by severity and evidence strength.
- **AI Investigator:** 6-stage autonomous analytical investigation pipeline with *What We Know / What We Don't Know* boundaries.
- **Evidence Graph:** Topological node graph linking signals, metrics, and actions.
- **Analytics:** Advanced scatter/bubble plot for QoE vs Stall Duration, correlation analysis cards ($r$, $R^2$, $p$-values), and context/resolution breakdowns.
- **Performance Monitoring:** Rule-based signal detection pipeline and Z-score threshold evaluation.
- **Intelligent Insights:** Categorized findings derived from standardized models.
- **Action Center:** Evidence-linked remediation priorities with transparent evidence strength ratings (`VERY STRONG`, `STRONG`, `MODERATE`).
- **Data & Methodology:** Full paper citations, data provenance definitions, and interactive Data Integrity Panel with audit log drawer.
- **Demo Walkthrough:** 5-step guided interactive walkthrough for project presentation.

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

## Production Build

```bash
# Execute TypeScript compilation and Vite production build
npm run build
```

The production assets will be generated in the `dist/` directory.

---

## Data Transparency Disclaimer

> *“StudioPulse analytical outputs are derived from the referenced public research dataset and should not be interpreted as live production telemetry.”*
