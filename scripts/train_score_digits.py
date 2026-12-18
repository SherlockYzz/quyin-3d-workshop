"""Rebuild the small offline jianpu glyph classifier from local print fonts."""
import os
from pathlib import Path
import sys

import cv2
import numpy as np
from PIL import ImageFont
from sklearn.neural_network import MLPClassifier
from threadpoolctl import threadpool_limits


def glyphs(folder):
    rng = np.random.default_rng(314)
    families = ("arial arialbd arialn ariblk calibri calibrib cambria times timesbd "
                "georgia georgiab cour verdana tahoma seguisb segoeui simhei simsun "
                "msyh msyhbd candara constan trebuc comic bahnschrift CENTURY").lower().split()
    for path in sorted(folder.iterdir()):
        if path.stem.lower() not in families or path.suffix.lower() not in ('.ttf','.ttc'):
            continue
        for size in (15, 22, 36, 55):
            font = ImageFont.truetype(str(path), size)
            for ch in "0123456789ABCDEFGabcdefgIpSlozt#|":
                glyph = font.getmask(ch, mode='L')
                pixels = np.array(glyph, dtype=np.uint8).reshape(glyph.size[::-1])
                for _ in range(8 if ch.isdigit() else 1):
                    angle = rng.uniform(-6, 6)
                    h, w = pixels.shape
                    rot = cv2.getRotationMatrix2D((w/2, h/2), angle, 1)
                    rot[:, 2] += 4
                    ink = cv2.warpAffine(pixels, rot, (w+8,h+8))
                    if rng.random() < .22:
                        ink = cv2.dilate(ink, np.ones((2,2),np.uint8))
                    mask = (ink > rng.integers(60,185)).astype('f')
                    x,y,w,h = cv2.boundingRect(mask.astype('uint8'))
                    if w < 1 or h < 5:
                        continue
                    data = cv2.resize(mask[y:y+h,x:x+w], (16,24), interpolation=cv2.INTER_AREA)
                    yield np.r_[data.ravel(), np.float32(w/h*3)], int(ch) if ch.isdigit() else 10


if __name__ == '__main__':
    fonts = Path(sys.argv[1] if len(sys.argv)>1 else os.environ['WINDIR']+'/Fonts')
    x, y = zip(*glyphs(fonts))
    with threadpool_limits(limits=2):
        model = MLPClassifier((48,), early_stopping=True, max_iter=120, random_state=42)
        model.fit(np.array(x, dtype='f'), y)
    assert len(model.classes_) == 11
    target = Path(__file__).resolve().parents[1]/'vendor/score/digits.bin'
    with target.open('wb') as out:
        for weights, biases in zip(model.coefs_, model.intercepts_):
            weights.astype('<f4').tofile(out)
            biases.astype('<f4').tofile(out)
    print(len(y), "training examples,", target.stat().st_size, "bytes")
