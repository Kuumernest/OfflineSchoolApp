import { useRef } from "react";
import { createIds } from "@/lib/clientId";
import type { CreateIds } from "@/lib/clientId";

/**
 * Stable ids for retries, renewed after a successful write so two identical
 * payments or expenses remain separate records.
 */
export function useAttemptId(): CreateIds {
  const ref = useRef<CreateIds | null>(null);
  if (ref.current === null) ref.current = createIds();
  return ref.current;
}

export default useAttemptId;
