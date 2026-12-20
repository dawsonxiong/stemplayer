"""Train the bar-level section model locally from cached songs.

    uv run --python 3.11 --with torch==2.16.0 --with numpy==2.4.6 python scripts/train_sections.py --validate

V6 uses the 500 training songs. V4 and v5 use the original 100.
The independent holdout is never loaded. See docs/research/sections-set.md.
"""

import argparse
from pathlib import Path

import numpy as np
import torch
from torch import nn

import section_corpus as corpus
import section_metrics as metrics
from section_limits import songs

analysis = corpus.analysis


def targets(edges, reference, version):
    """Cut, chorus membership, entry and exit, then the v6 section roles."""
    roles = analysis.SECTION_ROLES if version >= 6 else ()
    y = np.zeros((len(edges), 4 + len(roles)), np.float32)
    midpoints = (edges[:-1] + edges[1:]) / 2
    for span in reference[1:]:
        y[np.argmin(abs(edges - span.start)), 0] = 1
    for run in metrics.choruses(reference):
        y[:-1, 1][(midpoints >= run.start) & (midpoints < run.end)] = 1
        y[np.argmin(abs(edges - run.start)), 2] = 1
        y[np.argmin(abs(edges - run.end)), 3] = 1
    for span in reference:
        if span.label in roles:
            inside = (midpoints >= span.start) & (midpoints < span.end)
            y[:-1, 4 + roles.index(span.label)][inside] = 1
    # The last edge is the end of playback, not a decision at a bar start.
    return y[:-1]


def kernels(version):
    return (5, 9) if version >= 6 else (3, 5)


def batch(examples, version):
    # Match the zero padding at the end of a single song during inference.
    length = max(len(x) for x, y in examples) + sum(k // 2 for k in kernels(version))
    x = torch.zeros(len(examples), examples[0][0].shape[1], length)
    y = torch.zeros(len(examples), examples[0][1].shape[1], length)
    mask = torch.zeros(len(examples), 1, length)
    for i, (features, labels) in enumerate(examples):
        x[i, :, :len(features)] = torch.from_numpy(features.T)
        y[i, :, :len(labels)] = torch.from_numpy(labels.T)
        mask[i, :, :len(labels)] = 1
    return x, y, mask


def fit(batch_data, indices, seed, version):
    torch.manual_seed(seed)
    x, y, mask = batch_data
    width = 48 if version >= 6 else 24
    layers = []
    channels = x.shape[1]
    for k in kernels(version):
        layers.extend([nn.Conv1d(channels, width, k, padding=k // 2), nn.ReLU(), nn.Dropout(0.3)])
        channels = width
    model = nn.Sequential(*layers, nn.Conv1d(width, y.shape[1], 1))
    optimizer = torch.optim.AdamW(model.parameters(), lr=0.005, weight_decay=0.04)
    # Boundaries and especially chorus entries/exits are rare relative to other bars.
    positive = [5., 1., 12., 12.]
    if y.shape[1] > 4:
        positive.extend([10., 16., 1., 4., 6.])
    loss_fn = nn.BCEWithLogitsLoss(pos_weight=torch.tensor(positive).view(1, -1, 1), reduction="none")
    for _ in range(10):
        for group in torch.randperm(len(indices)).split(12):
            idx = indices[group.numpy()]
            loss = loss_fn(model(x[idx]), y[idx])
            optimizer.zero_grad()
            ((loss * mask[idx]).sum() / mask[idx].sum()).backward()
            optimizer.step()
    return model.eval()


def export_fit(batch_data, indices, version):
    models = [fit(batch_data, indices, seed, version) for seed in (0, 1)]
    weights = {}
    if version >= 6:
        weights["widths"] = np.array([*kernels(version), 1])
    for i, layers in enumerate(zip(*(list(model)[::3] for model in models))):
        # NumPy inference concatenates bars in time order before a matrix product.
        weights[f"w{i}"] = np.stack([layer.weight.detach().numpy().T.reshape(-1, layer.out_channels) for layer in layers])
        weights[f"b{i}"] = np.stack([layer.bias.detach().numpy() for layer in layers])
    with torch.no_grad():
        expected = torch.stack([model(batch_data[0]) for model in models]).mean(0)
    for x, mask, logits in zip(batch_data[0], batch_data[2], expected):
        length = int(mask.sum())
        actual = analysis.section_logits(x[:, :length].T.numpy(), weights)
        np.testing.assert_allclose(actual, logits[:, :length].T.numpy(), atol=2e-5, rtol=1e-5)
    return weights


def ensemble(batch_data, indices, version):
    x, y, mask = batch_data
    # A joint loss alone improved names but weakened the loop endpoints.
    # Keep the timing fits independent. The second pair scores roles on
    # those phrases before adjacent chorus phrases are merged.
    weights = export_fit((x, y[:, :4], mask), indices, version)
    if version >= 6:
        roles = export_fit(batch_data, indices, version)
        weights.update({f"role_{key}": value for key, value in roles.items()})
    return weights


def validate(rows, data, version):
    indices = np.arange(len(rows))
    scores = []
    for fold in range(5):
        # Hold out entire songs, never individual bars from the same recording.
        train = indices[indices % 5 != fold]
        fits = {v: ensemble(batch_data, train, v) for v, batch_data in data.items()}
        for edges, features, levels, previous, truth in rows[fold::5]:
            predictions = {3: previous}
            for v, weights in fits.items():
                revised = analysis.sections_from_bars(edges, features, levels, version=v, weights=weights)
                predictions[v] = metrics.playable(revised)
            pair = [metrics.measure(predictions[v], truth) for v in (version - 1, version)]
            scores.append([list(row.values()) for row in pair])
    counts = np.sum(scores, axis=0)
    old, new = metrics.f1(counts)
    for name, a, b, (hits, calls, reference) in zip(pair[0], old, new, counts[1]):
        print(f"{name}: {a:.3f} → {b:.3f} ({hits:.1f} matched / {calls:.1f} predicted / {reference:.1f} reference)")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--validate", action="store_true", help="compare five folds against the preceding version")
    parser.add_argument("--version", type=int, choices=(4, 5, 6), default=6)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--refit-v5", action="store_true", help="fit the v5 architecture on all 500 songs for comparison")
    args = parser.parse_args()
    if args.refit_v5:
        if not args.output or args.output.resolve() == analysis.section_weights_path(5).resolve():
            parser.error("--refit-v5 needs a separate --output to preserve the original v5 model")
        args.version = 5
    torch.set_num_threads(2)
    splits = ("train",) if args.version >= 6 or args.refit_v5 else ("dev", "test")
    rows = [row for split in splits for row in songs(split)]
    if args.version >= 5 and any("melody" not in levels for _, _, levels, _, _ in rows):
        parser.error("Missing vocal features. Run scripts/section_corpus.py --split train.")
    # Refit the baseline on the same folds. Its published weights have
    # seen some of the songs and would leak validation bars.
    data = {}
    first = max(4, args.version - 1) if args.validate else args.version
    for v in range(first, args.version + 1):
        data[v] = batch([
            (analysis.section_inputs(e, f, levels, version=v)[0], targets(e, truth, v))
            for e, f, levels, _, truth in rows
        ], v)
    if args.validate:
        validate(rows, data, args.version)
    weights = ensemble(data[args.version], np.arange(len(rows)), args.version)
    output = args.output or analysis.section_weights_path(args.version)
    np.savez(output, **weights)
    print(f"Exported {len(rows)}-song fit to {output}")


if __name__ == "__main__":
    main()
