# 多轮补充检查：READY / ASK / STOP
# 1. 校验补充后 LLM 输出的完整请求状态
# 2. 校验订单号 / SKU 是否真实来自用户历次输入
# 3. 累积 source_text，供下一轮继续做编号来源校验
# 4. 缺项或编号格式错误 → ASK
# 5. 结构矛盾 / 模型生成了用户没说过的编号 → STOP
# 6. READY / ASK 都生成当前最新 request_json
import json
import re

ORDER_RE = re.compile(r'^(?:HRXC|OUBWJ)[0-9]+$')
SKU_RE = re.compile(r'^(?:010401|010411|010412|010413|010414|010415)[0-9]{4}$')
ALLOWED_MISSING = {'ORDER_NO', 'SKU_CODE', 'QUERY_TARGET'}


def unique(values):
    result = []
    for value in values:
        if value not in result:
            result.append(value)
    return result


def appears_in_source(value, source_text):
    pattern = r'(?<![A-Za-z0-9])' + re.escape(value) + r'(?![A-Za-z0-9])'
    return re.search(pattern, source_text) is not None


def evaluate(p):
    out = {
        'route': 'STOP', 'question': '', 'message': '',
        'is_sufficient': False, 'validation_passed': False,
        'valid_order_nos': [], 'valid_sku_codes': [],
        'request_json': '', 'raw_user_focus': '',
        'need_human': False, 'handoff_summary': '', 'source_text': ''
    }

    def stop(text):
        out['route'] = 'STOP'
        out['message'] = text
        return out

    try:
        previous_source_text = p['source_text']
        user_response = p['user_response']
        if not isinstance(previous_source_text, str) or not previous_source_text.strip():
            raise ValueError('source_text 必须包含此前用户原话')
        if not isinstance(user_response, str):
            raise ValueError('user_response 必须为 String')
        source_text = previous_source_text.rstrip() + ('\n' + user_response.strip() if user_response.strip() else '')
        out['source_text'] = source_text

        raw_user_focus = p['raw_user_focus']
        if not isinstance(raw_user_focus, str):
            raise ValueError('raw_user_focus 必须为 String')
        raw_user_focus = raw_user_focus.strip()
        out['raw_user_focus'] = raw_user_focus

        need_human = p['need_human']
        if type(need_human) is not bool:
            raise ValueError('need_human 必须为 Boolean')
        out['need_human'] = need_human

        handoff_summary = p['handoff_summary']
        if not isinstance(handoff_summary, str):
            raise ValueError('handoff_summary 必须为 String')
        handoff_summary = handoff_summary.strip()
        out['handoff_summary'] = handoff_summary
        if need_human and not handoff_summary:
            raise ValueError('need_human=true 时 handoff_summary 不能为空')
        if not need_human and handoff_summary:
            raise ValueError('need_human=false 时 handoff_summary 应为空字符串')

        if not isinstance(p['order_nos'], list) or any(not isinstance(x, str) for x in p['order_nos']):
            raise ValueError('order_nos')
        order_nos = unique([x.strip() for x in p['order_nos'] if x.strip()])

        if not isinstance(p['products'], list):
            raise ValueError('products')
        products = []
        for item in p['products']:
            if not isinstance(item, dict):
                raise ValueError('products')
            product_name = item.get('product_name')
            sku_code = item.get('sku_code')
            if not isinstance(product_name, str):
                raise ValueError('product_name')
            if not isinstance(sku_code, str):
                raise ValueError('sku_code')
            product = {'product_name': product_name.strip(), 'sku_code': sku_code.strip()}
            if not product['product_name'] and not product['sku_code']:
                continue
            if product not in products:
                products.append(product)

        business_request = p['business_request']
        if not isinstance(business_request, str):
            raise ValueError('business_request')
        business_request = business_request.strip()

        customer_reply_requ = p['customer_reply_requ']
        order_requested = p['order_query_requ']
        product_requested = p['product_query_requ']
        if type(customer_reply_requ) is not bool:
            raise ValueError('customer_reply_requ')
        if type(order_requested) is not bool:
            raise ValueError('order_query_requ')
        if type(product_requested) is not bool:
            raise ValueError('product_query_requ')

        if not isinstance(p['missing_fields'], list):
            raise ValueError('missing_fields')
        if any(not isinstance(x, str) or x not in ALLOWED_MISSING for x in p['missing_fields']):
            raise ValueError('missing_fields')
        missing_fields = unique(p['missing_fields'])

        follow_up_question = p['follow_up_question']
        if not isinstance(follow_up_question, str):
            raise ValueError('follow_up_question')
        follow_up_question = follow_up_question.strip()

    except (KeyError, TypeError, ValueError) as exc:
        detail = str(exc.args[0]) if exc.args else type(exc).__name__
        return stop('补充信息未能形成有效查询结构（' + detail + '），请重新提交完整问题。')

    # 更新后的完整请求可能仍有可补充的任务或对象信息；仅真实造号、结构畸形应停止。
    inferred_missing = []
    if order_requested and not order_nos:
        inferred_missing.append('ORDER_NO')
    if (product_requested or products) and (not products or any(not item['sku_code'] for item in products)):
        inferred_missing.append('SKU_CODE')
    if (order_nos and not order_requested) or (not order_requested and not product_requested and products):
        inferred_missing.append('QUERY_TARGET')
    if inferred_missing:
        follow_up_question = ''

    sku_codes = unique([item['sku_code'] for item in products if item['sku_code']])
    for order_no in order_nos:
        if not appears_in_source(order_no, source_text):
            return stop('补充结果中出现用户未提供的销售订单号，已停止查询。')
    for sku_code in sku_codes:
        if not appears_in_source(sku_code, source_text):
            return stop('补充结果中出现用户未提供的商品编码，已停止查询。')

    invalid_orders = [x for x in order_nos if ORDER_RE.fullmatch(x) is None]
    invalid_skus = [x for x in sku_codes if SKU_RE.fullmatch(x) is None]
    valid_orders = [x for x in order_nos if ORDER_RE.fullmatch(x)]
    valid_skus = [x for x in sku_codes if SKU_RE.fullmatch(x)]
    out['valid_order_nos'] = valid_orders
    out['valid_sku_codes'] = valid_skus
    out['validation_passed'] = not invalid_orders and not invalid_skus

    product_keys = []
    for item in products:
        key = 'SKU:' + item['sku_code'] if item['sku_code'] else 'NAME:' + item['product_name']
        if key not in product_keys:
            product_keys.append(key)
    if len(order_nos) + len(product_keys) > 10:
        return stop('本次查询对象超过10个，请分组后重新提交。')

    pending_missing = list(missing_fields)
    for x in inferred_missing:
        if x not in pending_missing:
            pending_missing.append(x)
    if invalid_orders and 'ORDER_NO' not in pending_missing:
        pending_missing.append('ORDER_NO')
    if invalid_skus and 'SKU_CODE' not in pending_missing:
        pending_missing.append('SKU_CODE')
    pending_missing = unique(pending_missing)
    if not order_requested and not product_requested and not pending_missing:
        pending_missing.append('QUERY_TARGET')
        follow_up_question = ''

    valid_sku_set = set(valid_skus)
    safe_products = []
    for item in products:
        sku = item['sku_code']
        safe_item = {
            'product_name': item['product_name'],
            'sku_code': sku if sku in valid_sku_set else ''
        }
        if not safe_item['product_name'] and not safe_item['sku_code']:
            continue
        if safe_item not in safe_products:
            safe_products.append(safe_item)

    questions = []
    if pending_missing and follow_up_question:
        questions.append(follow_up_question)
    if pending_missing and not follow_up_question:
        if 'QUERY_TARGET' in pending_missing:
            questions.append('请明确本次要查询订单履约还是商品供给。')
        if 'ORDER_NO' in pending_missing:
            questions.append('请补充需要查询的完整销售订单号。')
        if 'SKU_CODE' in pending_missing:
            questions.append('请补充需要查询商品的十位商品编码。')
    for order_no in invalid_orders:
        questions.append(f'销售订单号“{order_no}”格式不正确，请核对完整订单号。')
    for sku_code in invalid_skus:
        questions.append(f'商品编码“{sku_code}”格式不正确，请核对完整的十位商品编码。')
    questions = unique([q.strip() for q in questions if isinstance(q, str) and q.strip()])
    next_question = '\n'.join(questions) if questions else ''

    is_sufficient = len(pending_missing) == 0
    out['is_sufficient'] = is_sufficient

    request = {
        'raw_user_focus': raw_user_focus,
        'order_nos': valid_orders,
        'products': safe_products,
        'business_request': business_request,
        'need_human': need_human,
        'handoff_summary': handoff_summary,
        'customer_reply_requ': customer_reply_requ,
        'order_query_requ': order_requested,
        'product_query_requ': product_requested,
        'missing_fields': pending_missing,
        'follow_up_question': next_question
    }
    out['request_json'] = json.dumps(request, ensure_ascii=False)

    if next_question:
        out['route'] = 'ASK'
        out['question'] = next_question
        return out

    if is_sufficient and out['validation_passed']:
        out['route'] = 'READY'
        return out

    return stop('当前信息尚不能安全进入查询。')


async def main(args: Args) -> Output:
    result = evaluate(args.params)
    return {
        'route': result['route'],
        'question': result['question'],
        'message': result['message'],
        'is_sufficient': result['is_sufficient'],
        'validation_passed': result['validation_passed'],
        'valid_order_nos': result['valid_order_nos'],
        'valid_sku_codes': result['valid_sku_codes'],
        'request_json': result['request_json'],
        'raw_user_focus': result['raw_user_focus'],
        'need_human': result['need_human'],
        'handoff_summary': result['handoff_summary'],
        'source_text': result['source_text']
    }
