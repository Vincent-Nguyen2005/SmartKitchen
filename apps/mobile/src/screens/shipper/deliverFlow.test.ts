/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { DELIVER_CAMERA_DENIED_TEXT, runDeliverFlow, type CaptureResult, type DeliverFlowDeps, type DeliveryPhoto } from "./deliverFlow";

type Photo = { uri: string };
const SAVED: DeliveryPhoto = { url: "/api/shopping-list/shipper/orders/o1/photo", takenAt: "2026-11-29T08:00:00.000Z" };

/** A scripted run: records every step in order. */
const scenario = (options: { existing?: DeliveryPhoto | null; hasPhoto?: boolean; capture?: CaptureResult<Photo>; uploadFails?: unknown; answer?: boolean }) => {
  const steps: string[] = [];
  const shownPhotos: Array<DeliveryPhoto | null> = [];
  const deps: DeliverFlowDeps<Photo> = {
    existingPhoto: options.existing ?? null,
    hasPhoto: options.hasPhoto ?? Boolean(options.existing),
    capture: async () => { steps.push("camera"); return options.capture ?? { status: "cancelled" }; },
    upload: async (photo) => {
      steps.push(`upload:${photo.uri}`);
      if (options.uploadFails !== undefined) throw options.uploadFails;
      return SAVED;
    },
    notify: (text) => steps.push(`notify:${text}`),
    onPhotoSaved: () => steps.push("saved"),
    confirm: async (photo) => { steps.push("confirm"); shownPhotos.push(photo); return options.answer ?? true; },
    deliver: async () => { steps.push("deliver"); },
  };
  return { deps, steps, shownPhotos };
};

test("no photo → camera → upload → confirm with the new photo → delivered", async () => {
  const { deps, steps, shownPhotos } = scenario({ capture: { status: "picked", photo: { uri: "file:///p.jpg" } } });
  assert.equal(await runDeliverFlow(deps), "delivered");
  assert.deepEqual(steps, ["camera", "upload:file:///p.jpg", "saved", "confirm", "deliver"]);
  assert.deepEqual(shownPhotos, [SAVED]);
});

test("'Chưa' after the photo: the order stays SHIPPING, the photo stays saved", async () => {
  const { deps, steps } = scenario({ capture: { status: "picked", photo: { uri: "p" } }, answer: false });
  assert.equal(await runDeliverFlow(deps), "kept");
  assert.deepEqual(steps, ["camera", "upload:p", "saved", "confirm"]);
});

test("camera cancelled: straight to the normal confirm without a photo, no extra question", async () => {
  const { deps, steps, shownPhotos } = scenario({ capture: { status: "cancelled" } });
  assert.equal(await runDeliverFlow(deps), "delivered");
  assert.deepEqual(steps, ["camera", "confirm", "deliver"]);
  assert.deepEqual(shownPhotos, [null]);
});

test("order already has a photo: no camera, the confirm shows that photo", async () => {
  const { deps, steps, shownPhotos } = scenario({ existing: SAVED });
  await runDeliverFlow(deps);
  assert.deepEqual(steps, ["confirm", "deliver"]);
  assert.deepEqual(shownPhotos, [SAVED]);
  // Has a photo whose URL is not loaded: still no camera, the confirm without a thumbnail.
  const unloaded = scenario({ existing: null, hasPhoto: true });
  await runDeliverFlow(unloaded.deps);
  assert.deepEqual(unloaded.steps, ["confirm", "deliver"]);
});

test("camera permission denied: a short message, then the normal confirm without a photo", async () => {
  const { deps, steps, shownPhotos } = scenario({ capture: { status: "denied" } });
  await runDeliverFlow(deps);
  assert.deepEqual(steps, ["camera", `notify:${DELIVER_CAMERA_DENIED_TEXT}`, "confirm", "deliver"]);
  assert.deepEqual(shownPhotos, [null]);
});

test("camera error: its message, then the normal confirm", async () => {
  const { deps, steps } = scenario({ capture: { status: "error", message: "Không mở được ảnh. Hãy thử lại." } });
  await runDeliverFlow(deps);
  assert.deepEqual(steps, ["camera", "notify:Không mở được ảnh. Hãy thử lại.", "confirm", "deliver"]);
});

test("upload failure: the error shown, the normal confirm WITHOUT a photo, nothing marked saved", async () => {
  const { deps, steps, shownPhotos } = scenario({ capture: { status: "picked", photo: { uri: "p" } }, uploadFails: Object.assign(new Error("x"), { status: 409 }) });
  assert.equal(await runDeliverFlow(deps), "delivered");
  assert.equal(steps.includes("saved"), false);
  assert.equal(steps[0], "camera");
  assert.equal(steps[1], "upload:p");
  assert.match(steps[2], /^notify:Chưa lưu được ảnh giao hàng: Đơn không còn ở trạng thái đang giao\. Bạn có thể thêm ảnh sau trong "Ảnh giao hàng"\.$/);
  assert.deepEqual(steps.slice(3), ["confirm", "deliver"]);
  assert.deepEqual(shownPhotos, [null]);
});
