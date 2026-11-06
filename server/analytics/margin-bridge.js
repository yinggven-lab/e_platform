// Compare the same SKUs at current quantities. Separate post-sale credits from
// shipment prices, and separate changes in box count from changes in SKU mix.
export function profitBridge(groups) {
  let price=0,promotion=0,cost=0,quantityAtBaseMargin=0,priorProfit=0,priorQty=0,currentQty=0,adjustments=0,assortment=0;
  for(const {current:c,previous:p,promotionDiscount=0} of groups){
    const credit=c.adjustmentRevenue-p.adjustmentRevenue;adjustments+=credit;
    if(!(c.qty>0&&p.qty>0)){
      assortment+=(c.gross_profit??0)-(p.gross_profit??0)-credit;
      continue;
    }
    const priceAt=t=>(t.net_revenue-t.adjustmentRevenue)/t.qty;
    const baseMargin=priceAt(p)-p.cost/p.qty;
    // Restore only discounts traced to a unique regular price in the comparison period.
    price+=c.qty*(priceAt(c)-priceAt(p))+promotionDiscount;
    promotion-=promotionDiscount;
    cost-=c.qty*(c.cost/c.qty-p.cost/p.qty);
    priorQty+=p.qty;currentQty+=c.qty;priorProfit+=p.qty*baseMargin;
    quantityAtBaseMargin+=(c.qty-p.qty)*baseMargin;
  }
  const volume=priorQty?(currentQty-priorQty)*priorProfit/priorQty:0;
  return {price,promotion,volume,mix:quantityAtBaseMargin-volume,cost,adjustments,assortment};
}

// Percentage-point bridge: within each SKU, apply the price change first at
// base-period unit cost, then change cost at the current price. Weight those
// changes by the current period's revenue share. Separate changes of share.
export function rateBridge(groups,currentRevenue) {
  let price=0,promotion=0,cost=0,adjustments=0,mix=0,other=0;
  for(const g of groups){
    const c=g.current,p=g.previous;
    mix+=g.mixEffect??0;
    other+=g.nonComparableEffect??0;
    if(g.rateEffect==null)continue;
    const netPrice=t=>(t.net_revenue-t.adjustmentRevenue)/t.qty;
    if(!(c.qty>0&&p.qty>0&&netPrice(c)>0&&netPrice(p)>0)){
      other+=g.rateEffect;continue;
    }
    const share=c.net_revenue/currentRevenue,oldCost=p.cost/p.qty,newCost=c.cost/c.qty;
    const oldPrice=netPrice(p),newPrice=netPrice(c);
    const beforePromotion=newPrice+(g.promotionDiscount??0)/c.qty;
    price+=share*oldCost*(1/oldPrice-1/beforePromotion)*100;
    promotion+=share*oldCost*(1/beforePromotion-1/newPrice)*100;
    cost+=share*(oldCost-newCost)/newPrice*100;
    const cleanMargin=(unitCost,unitPrice)=>(1-unitCost/unitPrice)*100;
    adjustments+=share*((c.gross_margin-cleanMargin(newCost,newPrice))-(p.gross_margin-cleanMargin(oldCost,oldPrice)));
  }
  return {price,promotion,cost,adjustments,mix,other};
}
