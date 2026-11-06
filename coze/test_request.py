"""Engineering checks for the request nodes exported from Coze (no API calls)."""
import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
import unittest


def load_node(name):
    scope = {'Args': object, 'Output': dict}
    source = Path(__file__).with_name(name).read_text(encoding='utf-8')
    exec(compile(source, name, 'exec'), scope)
    return scope


INITIAL = load_node('check-request.py')['evaluate']
FOLLOWUP = load_node('check-followup.py')['evaluate']
FINAL = load_node('final-request.py')['main']


def request(source, **fields):
    return dict(source_text=source, raw_user_focus='', order_nos=[], products=[],
                business_request='', need_human=False, handoff_summary='',
                customer_reply_requ=False, order_query_requ=False,
                product_query_requ=False, missing_fields=[], follow_up_question='',
                **fields)


class RequestTests(unittest.TestCase):
    def test_identifiers_alone_establish_query_without_model_intent(self):
        for source, field, expected in [
            ('HRXC994885983', 'valid_order_nos', ['HRXC994885983']),
            ('0104139900', 'valid_sku_codes', ['0104139900']),
            (' HRXC994885983，OUBWJ12345。', 'valid_order_nos', ['HRXC994885983', 'OUBWJ12345']),
            ('0104139900\n0104011234，0104139900', 'valid_sku_codes', ['0104139900', '0104011234']),
        ]:
            with self.subTest(source=source):
                p = request(source)
                p['missing_fields'] = ['QUERY_TARGET']
                result = INITIAL(p)
                self.assertEqual(result['route'], 'READY')
                self.assertEqual(result[field], expected)

    def test_unprovided_identifier_still_stops(self):
        p = request('0104139900')
        p['products'] = [{'sku_code': '0104011234', 'product_name': ''}]
        self.assertEqual(INITIAL(p)['route'], 'STOP')

    def test_explicit_nonquery_is_not_reinterpreted_from_embedded_id(self):
        p = request('不要查 HRXC994885983')
        result = INITIAL(p)
        self.assertNotEqual(result['route'], 'READY')
        self.assertEqual(result['valid_order_nos'], [])

    def test_missing_object_is_clarified_in_both_validators(self):
        p = request('查询商品库存')
        p['product_query_requ'] = True
        p['user_response'] = ''
        for evaluate in [INITIAL, FOLLOWUP]:
            with self.subTest(evaluate=evaluate.__code__.co_filename):
                result = evaluate(p)
                self.assertEqual(result['route'], 'ASK')
                self.assertIn('SKU_CODE', json.loads(result['request_json'])['missing_fields'])

    def test_followup_preserves_requested_focus(self):
        p = request('这个商品什么时候发货，订单 HRXC994885983')
        p.update(user_response='0104139900', raw_user_focus='订单中指定商品什么时候发货',
                 order_nos=['HRXC994885983'], order_query_requ=True,
                 product_query_requ=True, products=[{'product_name': '', 'sku_code': '0104139900'}])
        result = FOLLOWUP(p)
        self.assertEqual(result['route'], 'READY')
        self.assertEqual(result['raw_user_focus'], p['raw_user_focus'])
        self.assertEqual(result['valid_order_nos'], p['order_nos'])

    def test_unclear_target_cannot_execute_after_loop_limit(self):
        p = request('HRXC994885983 0104139900')
        p.update(order_query_requ=True, order_nos=['HRXC994885983'], missing_fields=['QUERY_TARGET'])
        result = asyncio.run(FINAL(SimpleNamespace(params={
            'route': 'ASK', 'request_json': json.dumps(p), 'message': '',
        })))
        self.assertFalse(result['can_query'])
        self.assertFalse(result['partial_mode'])


if __name__ == '__main__':
    unittest.main()
