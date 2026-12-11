import gzip, json, glob
from collections import defaultdict
SOL=10**9
coins={}
for f in sorted(glob.glob('../hamsyh-kit-20261211/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3-kit/dataset/events/*.gz')):
    for line in gzip.open(f,'rt'):
        e=json.loads(line)
        m=e.get('mint')
        if not m: continue
        c=coins.setdefault(m, {'create':None,'trades':[],'complete':False})
        if e['event']=='CreateEvent': c['create']=e
        elif e['event']=='TradeEvent': c['trades'].append(e)
        elif e['event']=='CompleteEvent': c['complete']=True
print('coins', len(coins))
# price = virtual_quote/virtual_token (lamports per token unit, scaled)
def price(e): return int(e['virtual_quote_reserves'])/int(e['virtual_token_reserves'])
rows=[]
for m,c in coins.items():
    if not c['create'] or not c['trades']: continue
    t=c['trades']
    p0=price(t[0])
    peak=max(price(x) for x in t)
    last=price(t[-1])
    maxres=max(int(x['real_quote_reserves'])/SOL for x in t)
    creator=c['create']['creator']
    early=[x for x in t if x['slot']-c['create']['slot']<=300]
    buyers=len({x['user'] for x in early if x['is_buy']})
    cbuy=sum(int(x['quote_amount'])/SOL for x in t if x['user']==creator and x['is_buy'] and x['slot']-c['create']['slot']<=5)
    rows.append(dict(m=m,peak=peak/p0,last=last/p0,maxres=maxres,buyers=buyers,cbuy=cbuy,n=len(t),comp=c['complete']))
import statistics as st
def summ(name,sel):
    s=[r for r in rows if sel(r)]
    if not s: print(name,0); return
    print(name, len(s), 'medPeak %.2f'%st.median(r['peak'] for r in s), 'peak>=2 %.0f%%'%(100*sum(r['peak']>=2 for r in s)/len(s)), 'peak>=1.3 %.0f%%'%(100*sum(r['peak']>=1.3 for r in s)/len(s)), 'medLast %.2f'%st.median(r['last'] for r in s), 'comp %.0f%%'%(100*sum(r['comp'] for r in s)/len(s)))
summ('all', lambda r: True)
summ('maxres>=10', lambda r: r['maxres']>=10)
summ('maxres>=30', lambda r: r['maxres']>=30)
summ('buyers>=10', lambda r: r['buyers']>=10)
summ('buyers>=20', lambda r: r['buyers']>=20)
summ('cbuy>=1', lambda r: r['cbuy']>=1)
summ('cbuy>=1&buyers>=10', lambda r: r['cbuy']>=1 and r['buyers']>=10)
summ('cbuy>=2&buyers>=15&maxres>=20', lambda r: r['cbuy']>=2 and r['buyers']>=15 and r['maxres']>=20)
summ('cbuy<0.2&buyers<5', lambda r: r['cbuy']<0.2 and r['buyers']<5)
