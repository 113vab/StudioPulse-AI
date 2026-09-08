import React, { useState } from 'react';
import type { PlaybackProfile } from '../../types';
import { resolveCopilotCommand } from '../../data/mockData';
import { Sparkles, X, Send } from 'lucide-react';

interface AskStudioPulseCopilotProps {
  profiles: PlaybackProfile[];
}

export const AskStudioPulseCopilot: React.FC<AskStudioPulseCopilotProps> = ({ profiles }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [inputCommand, setInputCommand] = useState('');
  const [messages, setMessages] = useState<
    { sender: 'user' | 'copilot'; text: string; evidence?: string; action?: string }[]
  >([
    {
      sender: 'copilot',
      text: 'Hello! I am StudioPulse AI Copilot. Ask any question regarding dataset signals, context comparisons, or investigation directions.',
      evidence: 'Dataset Loaded: ITU-T P.1203 Open Research Telemetry (12 PVS Profiles).',
      action: 'Click a suggested command below or type your query.'
    }
  ]);

  const suggestedCommands = [
    'Why is PVS_05 underperforming?',
    'Compare Mobile vs PC.',
    'Show dataset baseline MOS.',
    'What should engineering investigate first?'
  ];

  const handleSend = async (cmdText: string) => {
    if (!cmdText.trim()) return;

    const userMsg = { sender: 'user' as const, text: cmdText };
    setMessages((prev) => [...prev, userMsg]);
    setInputCommand('');

    try {
      const response = await fetch('/api/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: cmdText })
      });

      if (response.ok) {
        const data = await response.json();
        const copilotMsg = {
          sender: 'copilot' as const,
          text: data.aiInterpretation || 'No interpretation returned.',
          evidence: `${data.dataUsed || 'ITU-T P.1203 Dataset'} | ${data.calculatedResult || ''}`,
          action: `[DATA SOURCE: ${data.isLiveDatabase ? 'ClickHouse Cloud' : 'In-Memory Baseline'} | AI ENGINE: ${data.isLiveAi ? 'Google Gemini AI' : 'Rule Engine'}]`
        };
        setMessages((prev) => [...prev, copilotMsg]);
        return;
      }
    } catch {
      // Backend route not available, use client-side calculation fallback
    }

    const res = resolveCopilotCommand(cmdText, profiles);
    const fallbackMsg = {
      sender: 'copilot' as const,
      text: res.dataAnalysis,
      evidence: `${res.metricComparison.target} | Observed: ${res.metricComparison.observed} vs Baseline: ${res.metricComparison.baseline}`,
      action: `Recommendation: ${res.recommendation} [DATA SOURCE: ITU-T P.1203 Baseline | AI: Deterministic]`
    };

    setMessages((prev) => [...prev, fallbackMsg]);
  };

  return (
    <div className="fixed bottom-6 right-6 z-50">
      {/* Trigger Button */}
      {!isOpen && (
        <button
          onClick={() => setIsOpen(true)}
          className="flex items-center gap-2.5 px-4 py-3 rounded-2xl bg-gradient-to-r from-indigo-600 via-indigo-500 to-cyan-500 text-white font-semibold text-xs shadow-2xl hover:scale-105 transition-all border border-indigo-400/40 group"
        >
          <div className="p-1 rounded-lg bg-white/20">
            <Sparkles className="w-4 h-4 text-cyan-200 animate-spin" style={{ animationDuration: '6s' }} />
          </div>
          <span className="font-heading font-extrabold tracking-tight text-sm">
            ASK STUDIOPULSE
          </span>
          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping"></span>
        </button>
      )}

      {/* Floating Chat Modal */}
      {isOpen && (
        <div className="w-96 bg-slate-900/95 backdrop-blur-2xl border border-indigo-500/30 rounded-3xl shadow-2xl flex flex-col max-h-[550px] overflow-hidden text-xs animate-fadeIn">
          {/* Modal Header */}
          <div className="p-4 border-b border-slate-800 bg-slate-950/80 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-xl bg-gradient-to-tr from-indigo-600 to-cyan-400 text-white">
                <Sparkles className="w-4 h-4" />
              </div>
              <div>
                <h4 className="font-bold font-heading text-white text-sm">Ask StudioPulse AI</h4>
                <p className="text-[10px] text-slate-400">P.1203 Analytics Copilot</p>
              </div>
            </div>
            <button
              onClick={() => setIsOpen(false)}
              className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Messages Window */}
          <div className="flex-1 p-4 overflow-y-auto space-y-3.5 max-h-[340px]">
            {messages.map((m, idx) => (
              <div
                key={idx}
                className={`flex flex-col space-y-1 ${
                  m.sender === 'user' ? 'items-end' : 'items-start'
                }`}
              >
                <div
                  className={`p-3 rounded-2xl max-w-[85%] leading-relaxed ${
                    m.sender === 'user'
                      ? 'bg-indigo-600 text-white font-medium rounded-br-none'
                      : 'bg-slate-800/90 text-slate-200 border border-slate-700/80 rounded-bl-none'
                  }`}
                >
                  {m.text}
                </div>

                {m.evidence && (
                  <div className="p-2.5 rounded-xl bg-slate-950/80 border border-slate-800 text-[11px] text-slate-300 max-w-[85%] space-y-1">
                    <span className="text-[10px] text-indigo-400 font-bold uppercase block">
                      Supporting Evidence
                    </span>
                    <p>{m.evidence}</p>
                    {m.action && (
                      <span className="text-[10px] text-emerald-400 font-semibold block pt-1 border-t border-slate-800">
                        {m.action}
                      </span>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Suggested Command Chips */}
          <div className="px-3 py-2 bg-slate-950/50 border-t border-slate-800 flex gap-1.5 overflow-x-auto scrollbar-none">
            {suggestedCommands.map((sc) => (
              <button
                key={sc}
                onClick={() => handleSend(sc)}
                className="whitespace-nowrap px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-indigo-600/30 text-[10px] text-slate-300 border border-slate-700 hover:border-indigo-500/40 transition-all"
              >
                {sc}
              </button>
            ))}
          </div>

          {/* Input Form */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSend(inputCommand);
            }}
            className="p-3 border-t border-slate-800 bg-slate-900 flex items-center gap-2"
          >
            <input
              type="text"
              placeholder="Ask StudioPulse about telemetry..."
              value={inputCommand}
              onChange={(e) => setInputCommand(e.target.value)}
              className="flex-1 bg-slate-800 text-slate-100 text-xs px-3 py-2 rounded-xl border border-slate-700 focus:outline-none focus:border-indigo-500"
            />
            <button
              type="submit"
              className="p-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold shadow"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
