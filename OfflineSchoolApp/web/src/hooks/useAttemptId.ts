import { useState } from "react";
import { createIds } from "@/lib/clientId";
import type { CreateIds } from "@/lib/clientId";

/**
 * Stable ids for retries, renewed after a successful write so two identical
 * payments or expenses remain separate records. One manager per mounted form:
 * a lazy initial state is made once and kept (no ref read during render).
 */
export function useAttemptId(): CreateIds {
  const [ids] = useState<CreateIds>(() => createIds());
  return ids;
}

export default useAttemptId;
