import argparse
import csv
import json
import re
import sys
from decimal import Decimal, MAX_EMAX, MIN_EMIN, ROUND_HALF_EVEN, localcontext


AMOUNT_PATTERN = re.compile(
    r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?"
)
REQUIRED_COLUMNS = ("记录编号", "类型", "金额")


class InputError(Exception):
    def __init__(self, message, **details):
        self.payload = {"code": "INPUT_ERROR", "message": message, **details}
        super().__init__(message)


def parse_amount(raw, row):
    text = raw.strip()
    if not text:
        raise InputError("金额为空", code="INVALID_AMOUNT", row=row, field="金额")
    if not AMOUNT_PATTERN.fullmatch(text):
        raise InputError(
            f"金额必须为有限十进制数，实际值为 {raw!r}",
            code="INVALID_AMOUNT",
            row=row,
            field="金额",
        )
    amount = Decimal(text)
    if not amount.is_finite():
        raise InputError(
            "金额必须为有限十进制数", code="INVALID_AMOUNT", row=row, field="金额"
        )
    return amount


def reconcile(path):
    records = []
    with open(path, encoding="utf-8-sig", newline="") as source:
        reader = csv.reader(source, strict=True)
        header = next(reader, [])
        if any(header.count(column) != 1 for column in REQUIRED_COLUMNS):
            raise InputError("表头必须各包含一次：记录编号、类型、金额")
        type_index = header.index("类型")
        amount_index = header.index("金额")
        while True:
            row_number = reader.line_num + 1
            row = next(reader, None)
            if row is None:
                break
            if not row:
                continue
            raw = row[amount_index] if amount_index < len(row) else ""
            amount = parse_amount(raw, row_number)
            if len(row) != len(header):
                raise InputError("记录列数与表头不一致", row=row_number)
            records.append((row[type_index], amount))

    amounts = [amount for _, amount in records]
    minimum_exponent = min([amount.as_tuple().exponent for amount in amounts] + [-2])
    maximum_place = max([amount.adjusted() for amount in amounts] + [0])
    precision = max(28, maximum_place - minimum_exponent + len(str(len(records))) + 3)
    with localcontext() as context:
        context.prec = precision
        context.Emax = MAX_EMAX
        context.Emin = MIN_EMIN
        groups = {}
        total = Decimal(0)
        for category, amount in records:
            if category not in groups:
                groups[category] = [0, Decimal(0)]
            groups[category][0] += 1
            groups[category][1] += amount
            total += amount

        def formatted(amount):
            return format(
                amount.quantize(Decimal("0.01"), rounding=ROUND_HALF_EVEN), ".2f"
            )

        return {
            "record_count": len(records),
            "net_amount": formatted(total),
            "groups": [
                {"type": category, "record_count": count, "net_amount": formatted(net)}
                for category, (count, net) in groups.items()
            ],
        }


def main():
    parser = argparse.ArgumentParser(description="按原始类型精确核对 CSV 结算金额")
    parser.add_argument("csv_path", help="UTF-8 或带 BOM 的 CSV 文件路径")
    args = parser.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    try:
        result = reconcile(args.csv_path)
    except InputError as error:
        print(json.dumps(error.payload, ensure_ascii=False), file=sys.stderr)
        return 2
    except (OSError, UnicodeError, csv.Error) as error:
        print(
            json.dumps(
                {"code": "INPUT_ERROR", "message": str(error)}, ensure_ascii=False
            ),
            file=sys.stderr,
        )
        return 2
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
