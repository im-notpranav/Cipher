# SQLite discovery benchmark

Classifier 1.2.0 scored 120 columns against tests/ground_truth_saffron.csv.
Scores include provisional labels pending review. No manual overrides were applied.

| Label | TP | FP | FN | Precision | Recall |
|---|---:|---:|---:|---:|---:|
| PII_HIGH | 30 | 0 | 0 | 1.0000 | 1.0000 |
| FINANCIAL_CONFIDENTIAL | 19 | 0 | 0 | 1.0000 | 1.0000 |

46 columns require human review.
The gateway denies pending columns unless an explicit column rule applies.
