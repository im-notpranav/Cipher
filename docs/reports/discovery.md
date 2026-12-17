# SQLite discovery benchmark

Classifier 1.1.0 scored 77 columns against tests/ground_truth.csv.
Scores include provisional labels pending review. No manual overrides were applied.

| Label | TP | FP | FN | Precision | Recall |
|---|---:|---:|---:|---:|---:|
| PII_HIGH | 19 | 0 | 0 | 1.0000 | 1.0000 |
| FINANCIAL_CONFIDENTIAL | 15 | 0 | 0 | 1.0000 | 1.0000 |

30 columns require human review.
The gateway denies pending columns unless an explicit column rule applies.
