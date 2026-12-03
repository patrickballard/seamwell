"use client";
import { useEffect, useState } from "react";
import type { AgentInfo } from "@/lib/types";

let cache: Promise<AgentInfo[]> | null = null;

/** The agents and whether each is installed, fetched once per page load. */
export function useAgents(): AgentInfo[] {
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  useEffect(() => {
    cache ??= fetch("/api/agents")
      .then((r) => (r.ok ? r.json() : []))
      .catch(() => {
        cache = null;
        return [];
      });
    let live = true;
    cache.then((a) => live && setAgents(a));
    return () => {
      live = false;
    };
  }, []);
  return agents;
}
