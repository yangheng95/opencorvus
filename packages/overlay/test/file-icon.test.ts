import { expect, test } from "bun:test"
import { fileIconName } from "../src/utils/file-icon"

test("maps common deliverable extensions to open-source Lucide file icons", () => {
  expect(fileIconName("artifacts/screenshot.png")).toBe("file-image")
  expect(fileIconName("dist/index.html")).toBe("file-markup")
  expect(fileIconName("dist/assets/index-abc.js")).toBe("file-code")
  expect(fileIconName("dist/assets/index-abc.css")).toBe("file-style")
  expect(fileIconName("reports/model_metrics.json")).toBe("file-braces")
  expect(fileIconName("deliverables/attribution.xlsx")).toBe("file-spreadsheet")
  expect(fileIconName("deliverables/ic_deck.pptx")).toBe("presentation")
  expect(fileIconName("bundle/release.zip")).toBe("file-archive")
  expect(fileIconName("scripts/run_all.sh")).toBe("file-terminal")
  expect(fileIconName("media/demo.mp4")).toBe("file-video")
  expect(fileIconName("media/clip.wav")).toBe("file-audio")
  expect(fileIconName("models/scene.glb")).toBe("file-model")
  expect(fileIconName("data/opencorvus.db")).toBe("database")
  expect(fileIconName("paper/report.pdf")).toBe("file-document")
  expect(fileIconName("README.md")).toBe("file-document")
})

test("falls back to MIME type when path has no extension", () => {
  expect(fileIconName("artifact", "image/png")).toBe("file-image")
  expect(fileIconName("payload", "application/json; charset=utf-8")).toBe("file-braces")
  expect(fileIconName("document", "text/html")).toBe("file-markup")
  expect(fileIconName("sheet", "text/csv")).toBe("file-spreadsheet")
  expect(fileIconName("archive", "application/zip")).toBe("file-archive")
  expect(fileIconName("notes", "text/plain")).toBe("file-document")
})
