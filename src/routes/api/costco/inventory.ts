import { createFileRoute } from '@tanstack/react-router'


import { requireAuth } from '#/server/costco/auth'
import { getInventory } from '#/server/costco/inventory-service'


import type { InventorySort } from '#/server/costco/types'


const SORTS: Array<InventorySort> = [
  'name',
  'price_asc',
  'price_desc',
  'newest',
  'biggest_savings',
]


export const Route = createFileRoute('/api/costco/inventory')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const denied = requireAuth(request)
        if (denied) return denied
        const fail = (error: string, status=400) => Response.json({error},{status})
        if (request.headers.get('x-warehouse-action') !== 'prices') return fail('Invalid request',403)
        const key = process.env.SCAVIO_API_KEY
        if (!key) return fail('Live shelf prices need a Scavio key. Add SCAVIO_API_KEY to Vercel Production and redeploy. No credits used.',503)
        try {
          const {item, stores} = await request.json()
          if(typeof item !== 'string' || !/^\d{1,12}$/.test(item) || !Array.isArray(stores) || stores.length<1 || stores.length>10 || !stores.every(x=>typeof x==='string' && /^\d{1,6}$/.test(x))) return fail('Enter one item and 1–10 numeric store IDs.')
          const res=await fetch('https://api.scavio.dev/api/v1/costco/prices',{
            method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
            body:JSON.stringify({item_id:item,warehouse_ids:stores,country:'us'}), signal:AbortSignal.timeout(18000)
          })
          if(!res.ok) return fail('Price service returned '+res.status+'. Check the key, credits and store IDs.',502)
          const rows=(await res.json())?.data?.items || []
          const match=rows.find((r:any)=>String(r.item_number)===item) ?? (rows.length===1 && !rows[0].item_number ? rows[0] : null)
          const prices=(match?.warehouses || []).map((w:any)=>({store:String(w.warehouse_id),price:Number(w.final_price)})).filter((w:any)=>stores.includes(w.store)&&Number.isFinite(w.price)&&w.price>0)
          return Response.json({prices},{headers:{'Cache-Control':'no-store'}})
        } catch {return fail('Could not retrieve warehouse prices. Please retry later.',502)}
      },
      GET: async ({ request }) => {
        const denied = requireAuth(request)
        if (denied) return denied
        const p = new URL(request.url).searchParams
        const warehouseRaw = p.get('warehouse') ?? 'all'
        const sortRaw = p.get('sort') as InventorySort | null
        try {
          const result = await getInventory({
            warehouse: warehouseRaw === 'all' ? 'all' : Number(warehouseRaw),
            q: p.get('q') ?? undefined,
            category: p.get('category') ?? undefined,
            sort: sortRaw && SORTS.includes(sortRaw) ? sortRaw : 'name',
            dealsOnly: p.get('dealsOnly') === 'true',
            page: Math.max(1, Number(p.get('page') ?? 1)),
            pageSize: Math.min(
              100,
              Math.max(1, Number(p.get('pageSize') ?? 24)),
            ),
          })
          return Response.json(result)
        } catch (err) {
          return Response.json(
            { error: err instanceof Error ? err.message : 'Inventory failed' },
            { status: 500 },
          )
        }
      },
    },
  },
})
