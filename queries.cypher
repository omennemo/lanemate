-- Run against the committed store, e.g.:
--   relate query --database data/pool.rl "<statement>"      (or: relate query --database data/pool.rl  for a REPL)

-- 1. The graph schema
CALL db.schema.visualization();

-- 2. Discovered pools: size, monthly orders, net saving after the fixed pool cost
MATCH (p:Pool)
RETURN p.id AS pool, p.name AS name, p.size AS sellers, p.volume AS orders, round(p.net_saving) AS net_saving_inr
ORDER BY orders DESC;

-- 3. Lanes of one pool: volume, courier, tier reached (pricing came from (Courier)-[:HAS_TIER]->(Tier))
MATCH (p:Pool {id:'P01'})-[st:SHIPS_TO]->(d:Dest)
RETURN d.name AS destination, st.volume AS orders, st.courier AS courier, st.discount AS discount, round(st.rate*100)/100 AS rate
ORDER BY orders DESC;

-- 4. One seller's view: pool, pickup zone, and monthly saving vs shipping alone
MATCH (s:Seller {id:'S001'})-[:PICKS_UP_FROM]->(z:Zone)
OPTIONAL MATCH (s)-[:MEMBER_OF]->(p:Pool)
RETURN s.id AS seller, z.name AS zone, s.orders AS orders, p.id AS pool, round(s.saving_inr) AS saved_inr_per_month;

-- 5. Why pools are what they are: members of a pool are all within 40 km pairwise (NEAR edges)
MATCH (a:Seller)-[:MEMBER_OF]->(p:Pool {id:'P01'})<-[:MEMBER_OF]-(b:Seller)
WHERE a.id < b.id
OPTIONAL MATCH (a)-[r:NEAR]-(b)
RETURN count(*) AS member_pairs, count(r) AS pairs_with_near_edge, round(max(r.km)) AS max_km;

-- 6. Who stays solo and why: they have neighbours, but not enough combined volume to reach a tier and cover the pool cost
MATCH (s:Seller {pooled:false})-[:PICKS_UP_FROM]->(z:Zone)
OPTIONAL MATCH (s)-[r:NEAR]-(o:Seller) WHERE r.km <= 40
RETURN z.name AS zone, count(DISTINCT s) AS solo_sellers, count(r) AS near_edges_within_40km
ORDER BY solo_sellers DESC;

-- 7. Pricing is in the graph: best courier rate at a lane volume of 850 orders/month
MATCH (c:Courier)-[:HAS_TIER]->(t:Tier) WHERE t.from_orders <= 850
WITH c, max(t.from_orders) AS m
MATCH (c)-[:HAS_TIER]->(t2:Tier {from_orders: m})
RETURN c.name AS courier, t2.discount AS discount, c.base * (1 - t2.discount) AS rate ORDER BY rate LIMIT 1;

-- 8. What-if: how do P03's lane volumes change if seller S010 joined? (compare against tier thresholds)
MATCH (p:Pool {id:'P03'})-[st:SHIPS_TO]->(d:Dest)
OPTIONAL MATCH (:Seller {id:'S010'})-[x:SHIPS_ON]->(d)
RETURN d.name AS destination, st.volume AS now, st.volume + coalesce(x.orders, 0) AS with_seller, st.discount AS discount_now;
