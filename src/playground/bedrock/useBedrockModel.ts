import { useEffect, useState } from "react";
import { loadBedrockGeometry, type BedrockModel } from "./loadBedrockGeometry";

const cache = new Map<string, Promise<BedrockModel>>();
const resolved = new Map<string, BedrockModel>();

/** Shared per-URL load. The cache owns the model; never dispose it from components. */
export function loadBedrockModelCached(geoUrl: string, texUrl: string): Promise<BedrockModel> {
  const key = `${geoUrl}|${texUrl}`;
  let p = cache.get(key);
  if (!p) {
    p = loadBedrockGeometry(geoUrl, texUrl).then((m) => {
      resolved.set(key, m);
      return m;
    });
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return p;
}

export function useBedrockModel(
  geoUrl: string,
  texUrl: string
): { model: BedrockModel | null; error: Error | null } {
  const key = `${geoUrl}|${texUrl}`;
  const [state, setState] = useState<{ key: string; model: BedrockModel | null; error: Error | null }>(
    () => ({ key, model: resolved.get(key) ?? null, error: null })
  );

  useEffect(() => {
    let alive = true;
    loadBedrockModelCached(geoUrl, texUrl).then(
      (model) => alive && setState({ key, model, error: null }),
      (e) => alive && setState({ key, model: null, error: e instanceof Error ? e : new Error(String(e)) })
    );
    return () => {
      alive = false;
    };
  }, [geoUrl, texUrl, key]);

  if (state.key !== key) return { model: resolved.get(key) ?? null, error: null };
  return { model: state.model, error: state.error };
}
