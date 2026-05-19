import { useState, useEffect } from 'react';

export function useInterviewStability(isInterviewActive: boolean) {
  const [isOffline, setIsOffline] = useState(!navigator.onLine);
  const [tabViolations, setTabViolations] = useState(0);
  const [showCheatWarning, setShowCheatWarning] = useState(false);

  // Network Status Monitor
  useEffect(() => {
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Tab Visibility (Anti-Cheat) Monitor
  useEffect(() => {
    if (!isInterviewActive) return;

    const handleVisibilityChange = () => {
      if (document.hidden) {
        setTabViolations((prev) => prev + 1);
        setShowCheatWarning(true);
        
        // Auto-hide the warning after 5 seconds
        setTimeout(() => {
          setShowCheatWarning(false);
        }, 5000);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [isInterviewActive]);

  return { isOffline, tabViolations, showCheatWarning };
}
