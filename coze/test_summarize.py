"""Engineering fixtures for the deployed Coze code, without querying or changing tables."""
import asyncio
import json
import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
import summarize


class FixedClock(datetime):
    @classmethod
    def now(cls, tz=None):
        return datetime(2026, 10, 22, 12, 0, tzinfo=timezone(timedelta(hours=8))).astimezone(tz)


class OrderTimeTest(unittest.TestCase):
    def setUp(self):
        self.original_clock = summarize.datetime
        summarize.datetime = FixedClock

    def tearDown(self):
        summarize.datetime = self.original_clock

    def test_source_format_and_sla_boundary(self):
        base = dict(order_no='TEST-ORDER', line_no=1, order_status='ACTIVE', shipment_rule='WHOLE_ORDER',
                    order_at='10/21/26 11:00', sku_code='TESTSKU', ordered_qty=10, reserved_qty=10,
                    shipped_qty=0, shortage_qty=0, shipment_status='PREPARING', warehouse_code='SH')
        cases = [
            ('10/21/26 12:01', 'WITHIN_24H'),
            ('10/21/26 12:00', 'OVER_24H'),
            ('10/21/26 11:59', 'OVER_24H'),
            ('10/23/26 12:00', 'ALLOCATION_TIME_INVALID'),
            ('bad-date', 'ALLOCATION_TIME_INVALID'),
            ('', 'ALLOCATION_TIME_UNKNOWN'),
        ]
        for allocated, expected in cases:
            with self.subTest(allocated=allocated):
                result = asyncio.run(summarize.main(SimpleNamespace(params={
                    'request_json': json.dumps({'order_nos': ['TEST-ORDER']}),
                    'order_rows': [{**base, 'allocated_at': allocated}], 'direct_rows': [], 'shortage_rows': [],
                })))
                order = json.loads(result['query_facts_json'])['orders'][0]
                self.assertEqual(order['t1_status'], expected)
                self.assertEqual(order['ordered_at'], '2026-10-21T11:00:00+08:00')


if __name__ == '__main__':
    unittest.main()
