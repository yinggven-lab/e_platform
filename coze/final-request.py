import json


def unique(values):
    result = []
    for value in values:
        if value not in result:
            result.append(value)
    return result


def missing_labels(request):
    missing = request.get('missing_fields') or []
    labels = []
    if 'ORDER_NO' in missing:
        labels.append('销售订单号')
    if 'SKU_CODE' in missing:
        names = []
        for item in request.get('products') or []:
            if not isinstance(item, dict):
                continue
            name = item.get('product_name') or ''
            sku = item.get('sku_code') or ''
            if isinstance(name, str) and name.strip() and not str(sku).strip():
                if name.strip() not in names:
                    names.append(name.strip())
        labels.append(('、'.join(names) + '对应的商品编码') if names else '商品编码')
    if 'QUERY_TARGET' in missing:
        labels.append('明确的查询目标')
    return unique(labels)


async def main(args: Args) -> Output:
    p = args.params
    route = p.get('route') or ''
    request_json = p.get('request_json') or ''
    previous_message = p.get('message') or ''

    try:
        request = json.loads(request_json) if request_json else {}
    except Exception:
        request = {}

    order_nos = [x.strip() for x in request.get('order_nos', []) if isinstance(x, str) and x.strip()]
    sku_codes = []
    for item in request.get('products', []):
        if not isinstance(item, dict):
            continue
        sku = item.get('sku_code')
        if isinstance(sku, str) and sku.strip() and sku.strip() not in sku_codes:
            sku_codes.append(sku.strip())

    order_can_query = request.get('order_query_requ') is True and bool(order_nos)
    product_can_query = request.get('product_query_requ') is True and bool(sku_codes)
    # 查询目标未确认时不得在补充轮次耗尽后按残留编号发起部分查询。
    target_confirmed = 'QUERY_TARGET' not in (request.get('missing_fields') or [])
    can_query = route != 'STOP' and target_confirmed and (order_can_query or product_can_query)

    labels = missing_labels(request)
    unresolved = '仍缺少' + '、'.join(labels) if labels else ('仍有部分信息未补齐' if route == 'ASK' else '')
    partial_mode = route == 'ASK' and can_query
    partial_notice = (unresolved + '，正在为你查询已知信息。') if partial_mode else ''

    if route == 'STOP':
        message = previous_message or '补充信息存在结构异常，当前无法继续查询。'
    elif route == 'ASK' and not can_query:
        message = (unresolved + '，目前没有可查询的有效信息。') if unresolved else '当前仍缺少必要信息，目前没有可查询的有效信息。'
    elif route == 'READY' and not can_query:
        message = '当前没有可查询的有效订单或商品信息。'
    else:
        message = ''

    return {
        'route': route,
        'request_json': request_json,
        'message': message,
        'can_query': can_query,
        'partial_mode': partial_mode,
        'partial_notice': partial_notice
    }
