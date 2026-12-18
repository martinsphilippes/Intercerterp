"use client";

import { useEffect, useRef } from "react";
import { markNoticeReadAction } from "../../actions";

/** Marca o aviso como lido quando a pessoa de fato o abre (a página em si não altera nada). */
export function MarkRead({ id }: { id: string }) {
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    markNoticeReadAction(id).catch(() => undefined);
  }, [id]);
  return null;
}
