"use client";

import { useEffect, useRef, useState } from "react";

/** Formatos lidos pela câmera (os mesmos da consulta de preços e do PDV no celular). */
export const BARCODE_CAMERA_FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128"];

/** O navegador tem leitor de código de barras embutido (hoje: Chrome no Android; o Safari do iPhone não tem). */
export function barcodeCameraSupported(): boolean {
  return typeof window !== "undefined" && "BarcodeDetector" in window;
}

/**
 * Leitura de código de barras pela câmera traseira, com o leitor embutido do navegador. Enquanto `active`, procura um
 * código a cada 300 ms; no primeiro que achar, chama `onStop` (para fechar a câmera) e depois `onCode`. Sem permissão
 * da câmera ou sem leitor embutido, chama só `onStop`. Devolve a referência para o <video> que mostra a imagem.
 */
export function useBarcodeCamera(active: boolean, onCode: (code: string) => void, onStop: () => void) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cb = useRef({ onCode, onStop });
  cb.current = { onCode, onStop };
  useEffect(() => {
    if (!active || !barcodeCameraSupported()) return;
    let stream: MediaStream | null = null;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (stop) { stream.getTracks().forEach((t) => t.stop()); return; }
        if (!videoRef.current) return;
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        const detector = new (window as any).BarcodeDetector({ formats: BARCODE_CAMERA_FORMATS });
        const tick = async () => {
          if (stop || !videoRef.current) return;
          const codes = await detector.detect(videoRef.current).catch(() => []);
          if (codes[0]?.rawValue) {
            cb.current.onStop();
            cb.current.onCode(String(codes[0].rawValue));
            return;
          }
          timer = setTimeout(tick, 300);
        };
        void tick();
      } catch {
        cb.current.onStop();
      }
    })();
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [active]);
  return videoRef;
}

/** Só no cliente (evita diferença entre o HTML do servidor e o do navegador): há leitor embutido e a tela é de toque. */
export function useTouchBarcodeCamera(): boolean {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    setOk(barcodeCameraSupported() && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches);
  }, []);
  return ok;
}
