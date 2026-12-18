"""
Turn photos saved on the headset into a labelling job.

In the app, Settings > Privacy > "Save unclear instrument photos" keeps the
camera frames where the instrument model hesitated (an instrument-shaped box
it couldn't confidently name). "Share" sends them as a zip of .jpg photos,
each with a .json note of what the model thought it saw.

This script turns that folder into a YOLO dataset with pre-filled labels:

    python prelabel_captures.py --captures ~/Downloads/SPAI-training-photos \
        --out captures_v6 [--weights runs/v5_instruments/weights/best.pt]

Without --weights, labels come from the boxes the headset saved; their names
are the model's guesses and WILL need correcting. With --weights, a (usually
larger, GPU-trained) model re-labels each photo at a low threshold first.

Then open `captures_v6` in a labelling tool that reads YOLO format (Label
Studio, CVAT, Roboflow), fix every box and name, and add the corrected
images and labels to the training split, e.g.:

    cp captures_v6/images/* v5_dataset/train/images/
    cp captures_v6/labels/* v5_dataset/train/labels/

and keep a share of them (say every fifth) for validation instead, so the
score reflects real headset photos. See v6_real_photos.md.
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import re
import shutil

# Same order as build_instruments_v5.py, so class ids match the dataset.
NAMES = [
    "Adson Dressing Forceps",
    "Babcock Tissue Forceps",
    "Halsted Mosquito Forceps",
    "Mayo Hegar Needle Holder",
    "Operating Scissors",
    "Scalpel Handle 3",
]


def simplify(text: str) -> str:
    """'Mayo-Hegar Needle Holder', 'mayo_hegar_needle_holder' -> 'mayohegarneedleholder'."""
    return re.sub(r"[^a-z0-9]", "", text.lower())


# Names and catalog keys the app may report, mapped to class ids. The app's
# catalog calls the scalpel handle "Scalpel Handle No. 3".
ALIASES = {simplify(n): i for i, n in enumerate(NAMES)}
ALIASES[simplify("Scalpel Handle No. 3")] = NAMES.index("Scalpel Handle 3")
ALIASES[simplify("scalpel_handle_no_3")] = NAMES.index("Scalpel Handle 3")


def class_id(label: str | None, key: str | None) -> int | None:
    for candidate in (key, label):
        if candidate and simplify(candidate) in ALIASES:
            return ALIASES[simplify(candidate)]
    return None


def yolo_line(cls: int, box: list[float], width: int, height: int) -> str | None:
    """[x1, y1, x2, y2] in pixels -> 'cls cx cy w h', normalised and clipped."""
    if len(box) != 4 or width <= 0 or height <= 0:
        return None
    x1, y1, x2, y2 = (max(0.0, min(float(v), lim)) for v, lim in zip(box, (width, height, width, height)))
    if x2 <= x1 or y2 <= y1:
        return None
    cx, cy = (x1 + x2) / 2 / width, (y1 + y2) / 2 / height
    w, h = (x2 - x1) / width, (y2 - y1) / height
    return f"{cls} {cx:.6f} {cy:.6f} {w:.6f} {h:.6f}"


def labels_from_note(note: dict) -> list[str]:
    width, height = int(note.get("image_width", 0)), int(note.get("image_height", 0))
    lines = []
    for det in note.get("detections", []):
        cls = class_id(det.get("label"), det.get("key"))
        if cls is None:
            continue  # gloves, hands, or an instrument outside the six classes
        line = yolo_line(cls, det.get("box", []), width, height)
        if line:
            lines.append(line)
    return lines


def labels_from_model(model, image_path: str, conf: float) -> list[str]:
    result = model.predict(image_path, conf=conf, verbose=False)[0]
    height, width = result.orig_shape
    lines = []
    for box, cls in zip(result.boxes.xyxy.tolist(), result.boxes.cls.tolist()):
        mapped = class_id(result.names[int(cls)], None)
        if mapped is not None:
            line = yolo_line(mapped, box, width, height)
            if line:
                lines.append(line)
    return lines


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--captures", required=True, help="unzipped folder shared from the headset")
    ap.add_argument("--out", required=True)
    ap.add_argument("--weights", help="optional model to re-label with")
    ap.add_argument("--conf", type=float, default=0.15, help="threshold when re-labelling with --weights")
    args = ap.parse_args()

    images = sorted(glob.glob(os.path.join(args.captures, "**", "*.jpg"), recursive=True))
    if not images:
        raise SystemExit(f"No .jpg photos found under {args.captures}")

    model = None
    if args.weights:
        from ultralytics import YOLO  # only needed for re-labelling
        model = YOLO(args.weights)

    os.makedirs(os.path.join(args.out, "images"), exist_ok=True)
    os.makedirs(os.path.join(args.out, "labels"), exist_ok=True)

    labelled = empty = 0
    for image in images:
        stem = os.path.splitext(os.path.basename(image))[0]
        note_path = os.path.splitext(image)[0] + ".json"
        note = {}
        if os.path.exists(note_path):
            with open(note_path) as f:
                note = json.load(f)

        lines = labels_from_model(model, image, args.conf) if model else labels_from_note(note)
        shutil.copy2(image, os.path.join(args.out, "images", f"{stem}.jpg"))
        # An empty label file is valid YOLO: "no instrument here". Review those
        # too: either the model missed one, or it's a useful negative.
        with open(os.path.join(args.out, "labels", f"{stem}.txt"), "w") as f:
            f.write("\n".join(lines) + ("\n" if lines else ""))
        labelled += bool(lines)
        empty += not lines

    with open(os.path.join(args.out, "classes.txt"), "w") as f:
        f.write("\n".join(NAMES) + "\n")
    names = "\n".join(f"  {i}: {n}" for i, n in enumerate(NAMES))
    with open(os.path.join(args.out, "data.yaml"), "w") as f:
        f.write(f"path: {os.path.abspath(args.out)}\ntrain: images\nval: images\nnames:\n{names}\n")

    print(f"{len(images)} photos -> {args.out}: {labelled} pre-labelled, {empty} with no instrument box.")
    print("Every label is a guess. Review all of them before training.")


if __name__ == "__main__":
    main()
