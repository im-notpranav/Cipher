from datetime import datetime

from cipher.contracts import AuditAction, ColumnInfo, fingerprint_rows


def test_typed_fingerprints() -> None:
    columns = [
        ColumnInfo(name="kyc_meta", data_type="TEXT"),
        ColumnInfo(name="created", data_type="TIMESTAMP"),
    ]
    a = fingerprint_rows(
        "kyc_records", columns, [('{"b":1,"a":2}', "2026-01-01T01:00:00")]
    )
    b = fingerprint_rows(
        "kyc_records", columns, [({"a": 2, "b": 1}, datetime(2026, 1, 1, 1))]
    )
    assert a == b
    assert AuditAction.ACCESS_DENIED != AuditAction.POLICY_CHANGE
