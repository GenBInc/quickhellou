# Background blur assets

Served from this server, so turning on background blur in a call downloads
nothing from third parties (BackgroundBlur.ts).

- `selfie_segmenter.tflite`: MediaPipe selfie segmentation model (float16),
  from
  https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite
  Apache License 2.0, Google.
- `wasm/`: MediaPipe tasks-vision runtime (Apache License 2.0). Not in git:
  `build.sh` copies it from `videochat/client/node_modules/@mediapipe/tasks-vision/wasm`
  after the client build, so it always matches the installed version.
