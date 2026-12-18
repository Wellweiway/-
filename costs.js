const Costs=(function(){
const fl=x=>Math.floor(x+1e-9);
const amt=(p,s)=>Math.round(p*100)*s/100;
function validParams(p){
 return !!p&&typeof p==="object"&&
  [p.rate,p.disc,p.minFee,p.tax].every(v=>
   typeof v==="number"&&Number.isFinite(v)&&v>=0);
}
function fee(a,p){return a>0?Math.max(p.minFee,fl(a*p.rate*p.disc)):0}
function tax(a,p){return fl(a*p.tax)}
function trade(buy,sell,sh,p){
 const ba=amt(buy,sh),bf=fee(ba,p),bc=ba+bf;
 const sa=amt(sell,sh),sf=fee(sa,p),st=tax(sa,p),net=sa-sf-st;
 return {ba,bf,bc,sa,sf,st,net,pnl:net-bc,ret:bc>0?(net-bc)/bc:0};
}
function size(o,p){
 if(!o||typeof o!=="object"||!validParams(p))return 0;
 const {invest,capital,maxLoss,maxPct,buy,stop,unit}=o;
 if(![invest,capital,maxLoss,maxPct,buy,stop,unit].every(v=>
      typeof v==="number"&&Number.isFinite(v))||
    invest<=0||capital<=0||maxLoss<=0||
    maxPct<0||maxPct>100||buy<0.01||stop<0.01||buy<=stop||
    !Number.isSafeInteger(unit)||unit<=0)return 0;

 const lossPerShare=buy-stop;
 if(!Number.isFinite(lossPerShare)||lossPerShare<=0)return 0;
 let maxShares=Math.min(invest/buy,capital/buy,maxLoss/lossPerShare);
 if(maxPct>0)maxShares=Math.min(maxShares,capital*maxPct/100/buy);
 // Non-finite derived bounds are invalid input; never enter an unbounded loop.
 if(!Number.isFinite(maxShares)||maxShares<=0)return 0;

 const safeUnitLimit=Math.floor(Number.MAX_SAFE_INTEGER/unit);
 const maxUnits=Math.min(Math.floor(maxShares/unit),safeUnitLimit);
 if(!Number.isSafeInteger(maxUnits)||maxUnits<=0)return 0;

 const cap=maxPct>0?Math.min(capital,capital*maxPct/100):capital;
 const affordable=units=>{
  const shares=units*unit;
  if(!Number.isSafeInteger(shares)||shares<=0)return false;
  const result=trade(buy,stop,shares,p);
  return [result.bc,result.pnl].every(Number.isFinite)&&
   result.bc<=invest+1e-9&&
   -result.pnl<=maxLoss+1e-9&&
   result.bc<=cap+1e-9;
 };

 // Find the largest affordable unit count in O(log n), rather than
 // decrementing one lot at a time (which can stall on extreme inputs).
 let low=0,high=maxUnits;
 while(low<high){
  const middle=low+Math.ceil((high-low)/2);
  if(affordable(middle))low=middle;
  else high=middle-1;
 }
 return low*unit;
}
return {fee,tax,trade,size,amt,validParams};
})();
if(typeof module!=="undefined")module.exports=Costs;
