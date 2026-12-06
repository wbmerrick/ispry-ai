#!/usr/bin/env python3
"""Build the Tennessee city pages for local search from one template.

Writes public/telehealth-<slug>-tn.html for each city below, then keeps
vercel.json (clean-URL redirect + JSON-LD CSP hash), sitemap.xml, care.html
and the Jackson page's city links in step. Safe to re-run.
Run: python3 scripts/build-city-pages.py
"""
import base64, hashlib, html, json, re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PUB = ROOT / "public"
LASTMOD = "2026-12-06"

CITIES = [
    dict(slug="memphis", name="Memphis", county="Shelby County", west=True,
         lede="Memphis has urgent cares, but evenings and weekends can still mean a long wait in a lobby. iSpry sees adults who are physically in Tennessee by Telehealth, including people across Memphis and Shelby County.",
         nearby="Bartlett, Germantown, Collierville, Cordova, Arlington, Lakeland, Millington, and the rest of Shelby County",
         line="Live in Southaven or West Memphis and work in Memphis? iSpry can only see you while you are physically in Tennessee. Start from work, not from home."),
    dict(slug="nashville", name="Nashville", county="Davidson County", west=False,
         lede="Nashville traffic can turn a quick urgent-care visit into most of an afternoon. iSpry sees adults who are physically in Tennessee by Telehealth, including people across Nashville and Davidson County.",
         nearby="Antioch, Hermitage, Madison, Bellevue, Brentwood, Franklin, Hendersonville, Mt. Juliet, and the rest of Middle Tennessee",
         line=""),
    dict(slug="knoxville", name="Knoxville", county="Knox County", west=False,
         lede="From Knoxville, and from the ridges and lake towns around it, getting seen in person can mean a drive and a wait. iSpry sees adults who are physically in Tennessee by Telehealth, including people across Knox County.",
         nearby="Farragut, Powell, Halls, Maryville, Oak Ridge, Lenoir City, Sevierville, and the rest of East Tennessee",
         line=""),
    dict(slug="chattanooga", name="Chattanooga", county="Hamilton County", west=False,
         lede="Chattanooga sits right on the Georgia line, and a lot of people here cross it every day. iSpry sees adults who are physically in Tennessee by Telehealth, including people across Chattanooga and Hamilton County.",
         nearby="Hixson, East Ridge, Red Bank, Signal Mountain, Ooltewah, Soddy-Daisy, Cleveland, and the rest of Southeast Tennessee",
         line="Live in Rossville or Fort Oglethorpe and work in Chattanooga? iSpry can only see you while you are physically in Tennessee. Start from the Tennessee side of the line."),
    dict(slug="clarksville", name="Clarksville", county="Montgomery County", west=False,
         lede="Clarksville is one of the fastest-growing cities in Tennessee, and a lot of families here keep busy schedules. iSpry sees adults who are physically in Tennessee by Telehealth, including people across Clarksville and Montgomery County.",
         nearby="Sango, St. Bethlehem, Woodlawn, Palmyra, Ashland City, Dover, and the rest of the area",
         line="Clarksville is close to the Kentucky line. iSpry can only see you while you are physically in Tennessee, so start from the Tennessee side."),
    dict(slug="murfreesboro", name="Murfreesboro", county="Rutherford County", west=False,
         lede="Murfreesboro and Rutherford County keep growing, and so do the waits. iSpry sees adults who are physically in Tennessee by Telehealth, including people across Murfreesboro.",
         nearby="Smyrna, La Vergne, Christiana, Rockvale, Eagleville, Woodbury, Shelbyville, and the rest of Rutherford County",
         line=""),
    dict(slug="dyersburg", name="Dyersburg", county="Dyer County", west=True,
         lede="From Dyersburg, and from the farm towns around it, getting seen in person often means a drive. iSpry sees adults who are physically in Tennessee by Telehealth, including people in Dyersburg and Dyer County.",
         nearby="Newbern, Trimble, Halls, Ripley, Tiptonville, Trenton, and the rest of Northwest Tennessee",
         line=""),
    dict(slug="union-city", name="Union City", county="Obion County", west=True,
         lede="From Union City and the small towns of Obion County, the nearest open clinic can be a drive, especially at night. iSpry sees adults who are physically in Tennessee by Telehealth, including people in Union City.",
         nearby="Troy, Obion, Hornbeak, Samburg, South Fulton, Martin, and the rest of Northwest Tennessee",
         line="Union City is close to the Kentucky line. iSpry can only see you while you are physically in Tennessee, so start from the Tennessee side."),
    dict(slug="paris", name="Paris", county="Henry County", west=True,
         lede="From Paris and the lake country around Kentucky Lake, getting seen in person can mean a drive. iSpry sees adults who are physically in Tennessee by Telehealth, including people in Paris and Henry County.",
         nearby="Puryear, Henry, Springville, Buchanan, Big Sandy, Camden, Huntingdon, and the rest of the area",
         line="Paris is close to the Kentucky line. iSpry can only see you while you are physically in Tennessee, so start from the Tennessee side."),
    dict(slug="martin", name="Martin", county="Weakley County", west=True,
         lede="From Martin and the rest of Weakley County, the nearest open clinic can be a drive, especially at night or on a weekend. iSpry sees adults who are physically in Tennessee by Telehealth, including people in Martin.",
         nearby="Dresden, Sharon, Greenfield, Gleason, McKenzie, Union City, and the rest of Northwest Tennessee",
         line="UT Martin students over 18 can use iSpry too, as long as they are in Tennessee when they are seen."),
]

ALL_LINKS = [("jackson", "Jackson")] + [(c["slug"], c["name"]) for c in CITIES]

TEMPLATE = (PUB / "telehealth-jackson-tn.html").read_text()
HEAD_END = TEMPLATE.index("</head>")
BODY_START = TEMPLATE.index("<main id=\"content\">")
TRUST_START = TEMPLATE.index("<aside class=\"trust-block\"")
TRUST_END = TEMPLATE.index("</aside>") + len("</aside>")
FOOTER_START = TEMPLATE.index("</article>")
HEADER = TEMPLATE[TEMPLATE.index("<body>"):BODY_START]
TRUST = TEMPLATE[TRUST_START:TRUST_END]
FOOTER = TEMPLATE[FOOTER_START:]

def e(s):
    return html.escape(s, quote=True)

def city_links(current):
    links = [f'<a href="/telehealth-{s}-tn.html">{n}</a>' for s, n in ALL_LINKS if s != current]
    return '<p class="city-links">Other Tennessee cities: ' + " · ".join(links) + "</p>"

def build(c):
    slug, name = c["slug"], c["name"]
    url = f"https://ispry.ai/telehealth-{slug}-tn.html"
    title = f"Telehealth in {name}, TN - iSpry.ai"
    desc = (f"Telehealth for {name}, Tennessee and nearby towns. Skip the drive to urgent care. "
            "Adults in Tennessee can start a $75 visit, reviewed 24/7, including nights, weekends, and holidays. "
            "Most requests are reviewed within a few hours.")
    ld = {"@context": "https://schema.org", "@graph": [
        {"@type": "MedicalWebPage", "name": title, "url": url, "description": desc,
         "publisher": {"@type": "MedicalBusiness", "openingHours": "Mo-Su 00:00-23:59", "name": "iSpry.ai",
                       "legalName": "iSpry", "telephone": "+1-731-415-0724", "url": "https://ispry.ai/",
                       "logo": "https://ispry.ai/logo.png", "image": "https://ispry.ai/og.png",
                       "areaServed": {"@type": "State", "name": "Tennessee"}}},
        {"@type": "BreadcrumbList", "itemListElement": [
            {"@type": "ListItem", "position": 1, "name": "Home", "item": "https://ispry.ai/"},
            {"@type": "ListItem", "position": 2, "name": "Care in Tennessee", "item": "https://ispry.ai/care.html"},
            {"@type": "ListItem", "position": 3, "name": f"{name}, TN", "item": url}]}]}
    head = TEMPLATE[:HEAD_END]
    head = re.sub(r'<script type="application/ld\+json">\n.*?\n</script>',
                  lambda m: '<script type="application/ld+json">\n' + json.dumps(ld) + '\n</script>', head, flags=re.S)
    head = head.replace("Telehealth in Jackson, TN - iSpry.ai", e(title))
    head = head.replace("https://ispry.ai/telehealth-jackson-tn.html", url)
    head = re.sub(r'(<meta (?:name|property)="(?:description|og:description|twitter:description)" content=")[^"]*(")',
                  lambda m: m.group(1) + e(desc) + m.group(2), head)
    phone = 'Call or text <a href="tel:+17314150724">(731) 415-0724</a>.'
    if c["west"]:
        phone += " West Tennessee employers can ask about a small-employer plan on that line."
    line = f'\n    <h2>Good to know</h2>\n    <p>{e(c["line"])}</p>' if c["line"] else ""
    main = f'''<main id="content">
  <article class="wrap doc">
    <p class="mono kicker">{e(name)}, TN</p>
    <h1>Telehealth in {e(name)}, Tennessee.</h1>
    <p class="lede">{e(c["lede"])}</p>
    <p>You do not have to live in {e(name)}. You do have to be in Tennessee when the physician sees you. Your iSpry physician is a Tennessee-licensed physician (DO).</p>
    <p>Create an iSpry account, then talk with Spry. A one-time visit is $75. Requests are reviewed 24/7, including nights, weekends, and holidays. Most requests are reviewed within a few hours. {phone}</p>
    <p class="async-note">You describe the problem to Spry, your iSpry physician reviews the summary 24/7, and a video visit is used when the physician needs it — this is not a live waiting room.</p>
    <h2>Nearby</h2>
    <p>The same visit is for people in {e(c["nearby"])}. The rule is the state line, not the city limit.</p>{line}
    <h2>When to go in person</h2>
    <p>Chest pain, trouble breathing, signs of a stroke, a bad injury, or anything that feels like an emergency: call 911 or go to the nearest emergency room. Do not wait on a Telehealth visit.</p>
    <p><a class="btn" href="/#ask">Start from where you are</a></p>
    <p><a href="/uti-treatment-tennessee.html">UTI treatment</a> · <a href="/sore-throat-treatment-tennessee.html">Sore throat</a> · <a href="/sinus-infection-treatment-tennessee.html">Sinus infection</a> · <a href="/medication-refill-tennessee.html">Medication refills</a></p>
    {city_links(slug)}
'''
    return head + "</head>\n" + HEADER + main + TRUST + "\n\n" + FOOTER

def ld_hash(page):
    m = re.search(r'<script type="application/ld\+json">([\s\S]*?)</script>', page)
    return "'sha256-" + base64.b64encode(hashlib.sha256(m.group(1).encode()).digest()).decode() + "'"

def main():
    pages = {}
    for c in CITIES:
        page = build(c)
        path = PUB / f"telehealth-{c['slug']}-tn.html"
        old = path.read_text() if path.exists() else ""
        path.write_text(page)
        pages[c["slug"]] = (page, old)

    # Jackson page: add the city links once.
    jack = PUB / "telehealth-jackson-tn.html"
    jt = jack.read_text()
    jt = re.sub(r'\n    <p class="city-links">.*?</p>', "", jt)
    jt = jt.replace('<a href="/sore-throat-treatment-tennessee.html">Sore throat</a></p>\n',
                    '<a href="/sore-throat-treatment-tennessee.html">Sore throat</a></p>\n    ' + city_links("jackson") + "\n", 1)
    jack.write_text(jt)

    # vercel.json: redirects + CSP hashes (text edits keep the file's formatting).
    vj = ROOT / "vercel.json"
    vt = vj.read_text()
    for slug, (page, old) in pages.items():
        h = ld_hash(page)
        if old and "application/ld+json" in old:
            oh = ld_hash(old)
            if oh != h:
                vt = vt.replace(" " + oh, "")
        if h not in vt:
            vt = vt.replace("script-src ", "script-src " + h + " ", 1)
        src = f'"source": "/telehealth-{slug}-tn",'
        if src not in vt:
            anchor = '    {\n      "source": "/telehealth-jackson-tn",'
            block = f'    {{\n      "source": "/telehealth-{slug}-tn",\n      "destination": "/telehealth-{slug}-tn.html",\n      "permanent": true\n    }},\n'
            vt = vt.replace(anchor, block + anchor, 1)
    json.loads(vt)
    vj.write_text(vt)

    # sitemap.xml
    sm = PUB / "sitemap.xml"
    st = sm.read_text()
    for slug in pages:
        loc = f"https://ispry.ai/telehealth-{slug}-tn.html"
        if loc not in st:
            st = st.replace("</urlset>", f"  <url><loc>{loc}</loc><lastmod>{LASTMOD}</lastmod></url>\n</urlset>")
    sm.write_text(st)

    # care.html: one link per city, after Jackson.
    care = PUB / "care.html"
    ct = care.read_text()
    ct = re.sub(r'\n      <li><a href="/telehealth-(?!jackson)[a-z-]+-tn\.html">[^<]*</a></li>', "", ct)
    items = "".join(f'\n      <li><a href="/telehealth-{c["slug"]}-tn.html">Telehealth for {c["name"]}, TN</a></li>' for c in CITIES)
    jl = '<li><a href="/telehealth-jackson-tn.html">Telehealth for Jackson, TN</a></li>'
    ct = ct.replace(jl, jl + items, 1)
    care.write_text(ct)
    print(f"built {len(pages)} city pages")

if __name__ == "__main__":
    main()
