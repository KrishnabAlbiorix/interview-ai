import { useState } from "react";
import Editor from "@monaco-editor/react";
import { useInterviewStore } from "../store/useInterviewStore";
import { Play, Send, Code2 } from "lucide-react";

export function CodeEditor() {
  const {
    code,
    language,
    codeOutput,
    setCode,
    setLanguage,
    setCodeOutput,
    submitCodeToAi,
    isAiThinking,
  } = useInterviewStore();
  const [isRunning, setIsRunning] = useState(false);

  // Maps frontend language selection to Piston API requirements
  const languageMap: Record<string, { version: string }> = {
    javascript: { version: "18.15.0" },
    python: { version: "3.10.0" },
    java: { version: "15.0.2" },
  };

  const handleRunCode = async () => {
    setIsRunning(true);
    setCodeOutput("Executing...");
    try {
      const response = await fetch("https://emkc.org/api/v2/piston/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          language: language,
          version: languageMap[language].version,
          files: [{ content: code }],
        }),
      });
      const data = await response.json();
      setCodeOutput(
        data.run.output ||
          data.run.stderr ||
          "Executed successfully with no output.",
      );
    } catch (error) {
      setCodeOutput("Error executing code. Please try again.");
    } finally {
      setIsRunning(false);
    }
  };

  return (
    <div className="flex flex-col h-full bg-[#1e1e1e] rounded-xl overflow-hidden border border-gray-700">
      {/* Editor Header */}
      <div className="flex justify-between items-center p-3 bg-gray-900 border-b border-gray-700">
        <div className="flex items-center space-x-3">
          <Code2 className="w-5 h-5 text-blue-400" />
          <select
            value={language}
            onChange={(e) => setLanguage(e.target.value)}
            className="bg-gray-800 text-sm text-gray-200 border-none rounded outline-none p-1"
          >
            <option value="javascript">JavaScript (Node)</option>
            <option value="python">Python 3</option>
            <option value="java">Java</option>
          </select>
        </div>
        <div className="flex space-x-2">
          <button
            onClick={handleRunCode}
            disabled={isRunning}
            className="flex items-center space-x-1 px-3 py-1.5 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white text-sm rounded transition-colors"
          >
            <Play className="w-4 h-4" />
            <span>{isRunning ? "Running..." : "Run Code"}</span>
          </button>
          <button
            onClick={submitCodeToAi}
            disabled={isAiThinking}
            className="flex items-center space-x-1 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm rounded transition-colors"
          >
            <Send className="w-4 h-4" />
            <span>Submit to AI</span>
          </button>
        </div>
      </div>

      {/* Monaco Editor */}
      <div className="flex-1 min-h-[300px]">
        <Editor
          height="100%"
          language={language}
          theme="vs-dark"
          value={code}
          onChange={(val) => setCode(val || "")}
          options={{
            minimap: { enabled: false },
            fontSize: 14,
            wordWrap: "on",
          }}
        />
      </div>

      {/* Execution Terminal */}
      <div className="h-48 bg-black border-t border-gray-700 p-3 overflow-y-auto font-mono text-sm text-gray-300">
        <div className="text-gray-500 mb-1">Terminal Output:</div>
        <pre className="whitespace-pre-wrap">{codeOutput}</pre>
      </div>
    </div>
  );
}
