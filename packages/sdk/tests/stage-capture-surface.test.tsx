// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { StageCaptureSurface } from "../src/components/stage-capture-surface";
import { HostSessionProvider } from "../src/context/session-providers";
import { readPreviewControllerParent } from "../src/preview/identity";
import { supportsStageCapture } from "../src/runtime/stage-capture";

vi.mock("../src/preview/identity", () => ({
  readPreviewControllerParent: vi.fn(),
}));
vi.mock("../src/runtime/stage-capture", () => ({
  AIR_JAM_STAGE_CAPTURE_QUERY_PARAM: "aj_stage_capture",
  supportsStageCapture: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

it("keeps composing hosts outside the capture canvas and captures game hosts by default", () => {
  vi.mocked(supportsStageCapture).mockReturnValue(true);
  const children = <iframe title="Game" src="https://game.example" />;
  const composition = renderToStaticMarkup(
    <HostSessionProvider captureStage={false}>{children}</HostSessionProvider>,
  );
  expect(composition).toBe(renderToStaticMarkup(children));
  const game = renderToStaticMarkup(
    <HostSessionProvider>{children}</HostSessionProvider>,
  );
  expect(game).toContain('data-airjam-stage-capture=""');
  expect(game).toContain(composition);
});

it("keeps real phones, previews without opt-in and unsupported browsers in their original DOM", () => {
  vi.mocked(supportsStageCapture).mockReturnValue(true);
  window.history.replaceState(null, "", "/?aj_stage_capture=1");
  vi.mocked(readPreviewControllerParent).mockReturnValue(null);
  const real = render(
    <StageCaptureSurface role="controller">
      <button>Play</button>
    </StageCaptureSurface>,
  );
  expect(real.container.firstElementChild?.tagName).toBe("BUTTON");
  real.unmount();
  vi.mocked(readPreviewControllerParent).mockReturnValue({
    window,
    origin: window.location.origin,
  });
  for (const search of ["", "?aj_stage_capture=0", "?aj_stage_capture=true"]) {
    window.history.replaceState(null, "", `/${search}`);
    const phone = render(
      <StageCaptureSurface role="controller">
        <button>Play</button>
      </StageCaptureSurface>,
    );
    expect(phone.container.firstElementChild?.tagName).toBe("BUTTON");
    phone.unmount();
  }
  window.history.replaceState(null, "", "/?aj_stage_capture=1");
  vi.mocked(supportsStageCapture).mockReturnValue(false);
  const preview = render(
    <StageCaptureSurface role="controller">
      <button>Play</button>
    </StageCaptureSurface>,
  );
  expect(preview.container.firstElementChild?.tagName).toBe("BUTTON");
});

it("mounts one opted-in preview surface and preserves its controls across capability changes", () => {
  window.history.replaceState(null, "", "/?aj_stage_capture=1");
  vi.mocked(readPreviewControllerParent).mockReturnValue({
    window,
    origin: window.location.origin,
  });
  vi.mocked(supportsStageCapture).mockReturnValue(true);
  const reset = vi.fn();
  const drawElementImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    reset,
    drawElementImage,
  } as unknown as CanvasRenderingContext2D);
  Object.defineProperty(HTMLCanvasElement.prototype, "requestPaint", {
    configurable: true,
    value: vi.fn(),
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const tap = vi.fn();
  const children = <button onClick={tap}>Play</button>;
  const view = render(
    <StageCaptureSurface role="controller">{children}</StageCaptureSurface>,
  );
  const canvas = view.container.querySelector("canvas")!;
  const button = view.getByRole("button", { name: "Play" });
  button.focus();
  fireEvent.click(button);
  fireEvent(canvas, new Event("paint"));
  expect(document.activeElement).toBe(button);
  expect(tap).toHaveBeenCalledOnce();
  expect(drawElementImage).toHaveBeenCalledWith(
    canvas.firstElementChild,
    0,
    0,
    canvas.width,
    canvas.height,
  );
  vi.mocked(supportsStageCapture).mockReturnValue(false);
  window.history.replaceState(null, "", "/");
  view.rerender(
    <StageCaptureSurface role="controller">{children}</StageCaptureSurface>,
  );
  expect(view.container.querySelector("canvas")).toBe(canvas);
  expect(view.getByRole("button")).toBe(button);
  delete (HTMLCanvasElement.prototype as unknown as { requestPaint?: unknown })
    .requestPaint;
});
