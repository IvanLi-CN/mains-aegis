import {
  type After,
  ESPLoader,
  type FlashOptions,
  type IEspLoaderTerminal,
  Transport,
} from "esptool-js";
import type { FirmwareArtifactMatch } from "../api/types";
import type { SerialPortLike } from "../serial/transport";
import { firmwareArtifactFileUrl, firmwareArtifactImageFiles } from "./catalog";

export type WebSerialFlashStage =
  | "idle"
  | "request_port"
  | "connect"
  | "fetch"
  | "verify"
  | "write"
  | "reset"
  | "done"
  | "error";

export type WebSerialFlashProgress = {
  stage: WebSerialFlashStage;
  message: string;
  percent: number;
  written: number;
  total: number;
  fileIndex: number | null;
};

export type WebSerialFlashOptions = {
  artifactMatch: FirmwareArtifactMatch;
  preparePort: () => Promise<SerialPortLike | null>;
  onProgress: (progress: WebSerialFlashProgress) => void;
};

type FlashImage = {
  data: Uint8Array;
  address: number;
  size: number;
};

const RUN_APP_RESET_SEQUENCE = "D0|R1|W100|R0|W500|D0";

export function isWebSerialFlashSupported(): boolean {
  return typeof navigator !== "undefined" && Boolean(navigator.serial);
}

export async function flashArtifactWithWebSerial({
  artifactMatch,
  preparePort,
  onProgress,
}: WebSerialFlashOptions): Promise<void> {
  if (!isWebSerialFlashSupported()) {
    throw new Error("This browser does not expose the Web Serial API");
  }
  const flashImages = await loadVerifiedImages(artifactMatch, onProgress);
  const total = flashImages.reduce((sum, image) => sum + image.size, 0);
  const port = await preparePort();
  if (!port)
    throw new Error("The Web Serial session changed. Reconnect this device before flashing.");
  const transport = new Transport(port, true);
  let loader: ResettableEspLoader | null = null;
  try {
    const terminal: IEspLoaderTerminal = {
      clean: () => undefined,
      write: () => undefined,
      writeLine: () => undefined,
    };
    const espLoader = new ESPLoader({
      transport,
      baudrate: 921600,
      terminal,
      debugLogging: false,
    });
    loader = espLoader;
    onProgress(makeProgress("connect", "Connecting to ESP ROM loader", 12, 0, total, null));
    const chip = await espLoader.main("default_reset");
    if (!chip.toLowerCase().includes("esp32-s3") && !chip.toLowerCase().includes("esp32s3")) {
      throw new Error(`Unexpected chip detected: ${chip}`);
    }
    await writeFlashImages(espLoader, flashImages, total, onProgress);
    onProgress(makeProgress("reset", "Resetting device", 96, total, total, null));
    await resetIntoApplication(espLoader);
    onProgress(makeProgress("done", "Flash completed", 100, total, total, null));
  } catch (error) {
    await resetIntoApplication(loader).catch(() => undefined);
    throw error;
  } finally {
    await transport.disconnect().catch(() => undefined);
  }
}

async function loadVerifiedImages(
  artifactMatch: FirmwareArtifactMatch,
  onProgress: WebSerialFlashOptions["onProgress"],
): Promise<FlashImage[]> {
  const imageFiles = firmwareArtifactImageFiles(artifactMatch.artifact);
  if (imageFiles.length === 0) {
    throw new Error(
      "Selected artifact does not include Web Serial flash images with flash addresses",
    );
  }
  const signal = AbortSignal.timeout(30_000);
  onProgress(
    makeProgress("fetch", "Fetching firmware images", 5, 0, totalManifestBytes(imageFiles), null),
  );
  const images = await Promise.all(
    imageFiles.map(async (file) => {
      const response = await fetch(firmwareArtifactFileUrl(artifactMatch, file.path), { signal });
      if (!response.ok) throw new Error(`Failed to fetch ${file.path}: HTTP ${response.status}`);
      const data = new Uint8Array(await response.arrayBuffer());
      return { file, data };
    }),
  );

  onProgress(
    makeProgress(
      "verify",
      "Verifying firmware image hashes",
      12,
      0,
      totalManifestBytes(imageFiles),
      null,
    ),
  );
  for (const image of images) {
    const actual = await sha256Hex(image.data);
    if (actual !== image.file.sha256) {
      throw new Error(`SHA-256 mismatch for ${image.file.path}`);
    }
  }

  return images.map(({ file, data }) => ({
    data,
    address: file.flash_address,
    size: data.byteLength,
  }));
}

async function writeFlashImages(
  loader: { writeFlash: (options: FlashOptions) => Promise<void> },
  flashImages: FlashImage[],
  total: number,
  onProgress: WebSerialFlashOptions["onProgress"],
): Promise<void> {
  const writtenByFile = new Map<number, number>();
  const flashOptions: FlashOptions = {
    fileArray: flashImages.map((image) => ({ data: image.data, address: image.address })),
    flashMode: "dio",
    flashFreq: "40m",
    flashSize: "4MB",
    eraseAll: false,
    compress: true,
    reportProgress: (fileIndex, written, fileTotal) => {
      writtenByFile.set(fileIndex, Math.min(written, fileTotal));
      const aggregateWritten = Array.from(writtenByFile.values()).reduce(
        (sum, value) => sum + value,
        0,
      );
      onProgress(
        makeProgress(
          "write",
          "Writing firmware",
          12 + Math.round((aggregateWritten / Math.max(total, 1)) * 78),
          aggregateWritten,
          total,
          fileIndex,
        ),
      );
    },
  };

  onProgress(makeProgress("write", "Writing firmware", 12, 0, total, 0));
  await loader.writeFlash(flashOptions);
}

type ResettableEspLoader = {
  after: (resetMode?: After, usingUsbOtg?: boolean, sequenceString?: string) => Promise<void>;
};

async function resetIntoApplication(loader: ResettableEspLoader | null): Promise<void> {
  if (!loader) return;
  await loader.after("custom_reset", false, RUN_APP_RESET_SEQUENCE);
}

function makeProgress(
  stage: WebSerialFlashStage,
  message: string,
  percent: number,
  written: number,
  total: number,
  fileIndex: number | null,
): WebSerialFlashProgress {
  return {
    stage,
    message,
    percent: Math.max(0, Math.min(100, percent)),
    written,
    total,
    fileIndex,
  };
}

function totalManifestBytes(files: Array<{ size: number }>): number {
  return files.reduce((sum, file) => sum + file.size, 0);
}

async function sha256Hex(data: Uint8Array): Promise<string> {
  const copied = new Uint8Array(data.byteLength);
  copied.set(data);
  const digest = await crypto.subtle.digest("SHA-256", copied);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
