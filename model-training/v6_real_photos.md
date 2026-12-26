# v6: train on real headset photos

v5 names handheld instruments correctly about 72% of the time on synthetic
handheld composites, and its weakest classes are the thin ones (scalpel
handle 66%, Halsted mosquito 48%). It has never seen a real instrument in a
gloved hand through the headset camera. v6 closes that gap with real photos,
mostly the ones the current model gets wrong.

## 1. Collect (on the headset)

Settings > Privacy > **Save unclear instrument photos**. While a student works,
SPAI keeps any frame where it saw something instrument-shaped but wasn't sure
enough to name it (confidence 25–60%, or an unnamed instrument). It saves at
most one photo every 3 seconds and stops at 300. Photos stay on the headset.

To get good coverage fast, run a dedicated session: hold each of the six
instruments in gloved hands at the real bench, slowly turning it, near and
far, with the tray in and out of view. Then do the same for the instruments
the model mixes up.

**Prepare to share**, then **Share** (AirDrop to the Mac) sends a zip of
photos plus a .json note per photo with the model's guesses. Use **Delete**
when you're done.

## 2. Pre-label

    unzip SPAI-training-photos-*.zip -d captures_raw
    python scripts/prelabel_captures.py --captures captures_raw --out captures_v6
    # or re-label with a stronger model first:
    #   --weights runs/v5_instruments/weights/best.pt --conf 0.15

## 3. Fix the labels

Open `captures_v6` (YOLO format, `classes.txt` included) in Label Studio, CVAT
or Roboflow. Correct every name and box: the pre-labels are the model's
mistakes by design. Leave a label file empty when there is truly no
instrument; those are useful negatives.

## 4. Train

Put roughly four in five corrected photos into `v5_dataset/train` and one in
five into `v5_dataset/val`. Keep 50 or so as a separate `test_headset` set
that is never trained on, since that is the number that matters. Then, on a
GPU (Colab T4 is fine):

    python scripts/train_instruments_v5.py --data v5_dataset/data.yaml \
        --imgsz 640 --epochs 120 --name v6_instruments
    python scripts/eval_instruments.py --weights runs/v6_instruments/weights/best.pt \
        --images v5_dataset/test_headset/images --labels v5_dataset/test_headset/labels

Ship it the same way as v5 (see v5_instruments.md, "Reproduce", step 5) only
if it beats v5 on `test_headset` and does no worse on `test_astra`.
