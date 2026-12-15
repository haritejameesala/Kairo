"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { kairoDb, type AISettings } from "./local-db";
import { completeWithProvider, type AIMessage, type ProviderId } from "./ai-provider";

type Preferences = Omit<AISettings, "id" | "rememberKey" | "updatedAt">;
type AiSessionValue = {
  apiKey: string;
  preferences: Preferences | null;
  setApiKey(value: string): void;
  savePreferences(value: Preferences): Promise<void>;
  testProvider(value: Preferences): Promise<string>;
};

const AiSessionContext = createContext<AiSessionValue | null>(null);

export function AiSessionProvider({ children }: { children: React.ReactNode }) {
  const [apiKey, setApiKey] = useState("");
  const [preferences, setPreferences] = useState<Preferences | null>(null);

  useEffect(() => {
    let active = true;
    void kairoDb.aiSettings.get("active").then((settings) => {
      if (active && settings) {
        setPreferences({ provider: settings.provider, model: settings.model, baseUrl: settings.baseUrl });
      }
    });
    return () => { active = false; };
  }, []);

  const savePreferences = useCallback(async (value: Preferences) => {
    const settings: AISettings = {
      id: "active",
      ...value,
      rememberKey: false,
      updatedAt: new Date().toISOString(),
    };
    await kairoDb.aiSettings.put(settings);
    setPreferences(value);
  }, []);

  const testProvider = useCallback(async (value: Preferences) => {
    return completeWithProvider({
      ...value,
      apiKey,
      messages: [{ role: "user", content: "Reply with the word OK." } satisfies AIMessage],
    });
  }, [apiKey]);

  const value = useMemo(
    () => ({ apiKey, preferences, setApiKey, savePreferences, testProvider }),
    [apiKey, preferences, savePreferences, testProvider],
  );
  return <AiSessionContext.Provider value={value}>{children}</AiSessionContext.Provider>;
}

export function useAiSession(): AiSessionValue {
  const value = useContext(AiSessionContext);
  if (!value) throw new Error("useAiSession must be used inside AiSessionProvider.");
  return value;
}

export type { Preferences as AiPreferences, ProviderId };
