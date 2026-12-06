#!/usr/bin/env python3
"""Build the Tennessee city and condition pages for local search.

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
    dict(slug="cookeville", name="Cookeville", county="Putnam County", west=False,
         lede="From Cookeville and the Upper Cumberland, getting seen in person can mean a drive and a wait, especially after hours. iSpry sees adults who are physically in Tennessee by Telehealth, including people across Putnam County.",
         nearby="Algood, Baxter, Monterey, Sparta, Livingston, Gainesboro, Crossville, and the rest of the Upper Cumberland",
         line="Tennessee Tech students 18 and older can use iSpry too, as long as they are in Tennessee when they are seen."),
    dict(slug="johnson-city", name="Johnson City", county="Washington County", west=False,
         lede="From Johnson City and the mountain towns around it, getting seen in person can mean a drive, especially on a weekend. iSpry sees adults who are physically in Tennessee by Telehealth, including people across the Tri-Cities.",
         nearby="Jonesborough, Elizabethton, Gray, Erwin, Kingsport, Bristol, and the rest of Northeast Tennessee",
         line="ETSU students 18 and older can use iSpry too, as long as they are in Tennessee when they are seen."),
    dict(slug="kingsport", name="Kingsport", county="Sullivan County", west=False,
         lede="Kingsport sits close to the Virginia line, and a lot of people here cross it for work. iSpry sees adults who are physically in Tennessee by Telehealth, including people across Kingsport and Sullivan County.",
         nearby="Church Hill, Mount Carmel, Blountville, Bristol, Rogersville, Johnson City, and the rest of the Tri-Cities",
         line="Kingsport is close to the Virginia line. iSpry can only see you while you are physically in Tennessee, so start from the Tennessee side."),
    dict(slug="columbia", name="Columbia", county="Maury County", west=False,
         lede="Columbia and Maury County keep growing, and so do the waits. iSpry sees adults who are physically in Tennessee by Telehealth, including people across Columbia.",
         nearby="Spring Hill, Mount Pleasant, Culleoka, Santa Fe, Lewisburg, Pulaski, and the rest of Maury County",
         line=""),
    dict(slug="cleveland", name="Cleveland", county="Bradley County", west=False,
         lede="From Cleveland and the towns around it, getting seen in person can mean a drive and a wait. iSpry sees adults who are physically in Tennessee by Telehealth, including people across Bradley County.",
         nearby="Charleston, Ocoee, McDonald, Benton, Athens, Ooltewah, and the rest of Southeast Tennessee",
         line="Lee University students 18 and older can use iSpry too, as long as they are in Tennessee when they are seen."),
    dict(slug="franklin", name="Franklin", county="Williamson County", west=False,
         lede="Franklin schedules are full, and an afternoon in an urgent-care lobby is hard to fit in. iSpry sees adults who are physically in Tennessee by Telehealth, including people across Franklin and Williamson County.",
         nearby="Brentwood, Spring Hill, Thompson's Station, Nolensville, Fairview, Leiper's Fork, and the rest of Williamson County",
         line=""),
    dict(slug="lebanon", name="Lebanon", county="Wilson County", west=False,
         lede="From Lebanon and the rest of Wilson County, getting seen in person can mean a drive and a wait. iSpry sees adults who are physically in Tennessee by Telehealth, including people in Lebanon.",
         nearby="Mt. Juliet, Watertown, Gladeville, Carthage, Hartsville, and the rest of Wilson County",
         line="Cumberland University students 18 and older can use iSpry too, as long as they are in Tennessee when they are seen."),
    dict(slug="tullahoma", name="Tullahoma", county="Coffee County", west=False,
         lede="From Tullahoma and the small towns around it, the nearest open clinic can be a drive, especially at night. iSpry sees adults who are physically in Tennessee by Telehealth, including people across Coffee County.",
         nearby="Manchester, Winchester, Estill Springs, Decherd, Lynchburg, Shelbyville, and the rest of Southern Middle Tennessee",
         line=""),
]

# Condition pages: built from the sinus page's layout.
CONDITIONS = [
    dict(slug="pink-eye-treatment-tennessee", topic="pink-eye", kicker="Pink eye",
         h1="Online pink eye treatment in Tennessee.",
         title="Online pink eye treatment in Tennessee",
         desc="Red, itchy, or crusty eyes. Adults physically in Tennessee start with Spry, then a physician reviews a $75 visit 24/7, including nights, weekends, and holidays. Most requests are reviewed within a few hours.",
         lede="A red, itchy, crusty eye is miserable, and it does not always need a trip to a clinic. Adults who are physically in Tennessee can start with Spry, then your iSpry physician reviews the case.",
         body="Many cases of pink eye are caused by a virus or allergies and do not need antibiotic drops. Your physician may ask for a photo of the eye. If you wear contact lenses, take them out and say so. A physician decides any prescription. Spry does not.",
         flags=["Eye pain (not just itching or grit), light hurting your eyes, or blurry vision that does not clear with blinking needs an in-person eye exam today.",
                "A red, painful eye while wearing contact lenses, an eye injury, or a chemical in the eye needs in-person care now.",
                "Swelling and redness of the eyelid and skin around the eye with a fever needs in-person care today."]),
    dict(slug="yeast-infection-treatment-tennessee", topic="yeast", kicker="Yeast infection",
         h1="Online yeast infection treatment in Tennessee.",
         title="Online yeast infection treatment in Tennessee",
         desc="Vaginal itching and thick discharge. Adults physically in Tennessee start with Spry, then a physician reviews a $75 visit 24/7, including nights, weekends, and holidays. Most requests are reviewed within a few hours.",
         lede="Itching, burning, and thick white discharge are uncomfortable and hard to ignore. Adults who are physically in Tennessee can start with Spry, then your iSpry physician reviews the case privately.",
         body="Other problems, including some infections passed by sex, can look like a yeast infection. Your physician may recommend testing or an in-person exam, especially for a first infection or one that keeps coming back. Tell Spry if you are pregnant or could be. A physician decides any prescription. Spry does not.",
         flags=["Fever, pain in the lower belly or pelvis, or discharge with a strong odor needs in-person care.",
                "A possible new sexual exposure, sores, or blisters need testing in person.",
                "Four or more infections in a year, or symptoms that do not improve after treatment, need an exam."]),
    dict(slug="allergy-treatment-tennessee", topic="allergies", kicker="Allergies",
         h1="Online allergy treatment in Tennessee.",
         title="Online seasonal allergy treatment in Tennessee",
         desc="Sneezing, itchy eyes, and a runny nose every season. Adults physically in Tennessee start with Spry, then a physician reviews a $75 visit 24/7, including nights, weekends, and holidays. Most requests are reviewed within a few hours.",
         lede="Tennessee pollen seasons are long. Sneezing, itchy eyes, and a nose that will not stop running can wear you down. Adults who are physically in Tennessee can start with Spry, then your iSpry physician reviews the case.",
         body="Tell Spry what you have already tried, what time of year it gets worse, and whether you have asthma. Your physician builds a plan, which may use over-the-counter medicine or a prescription. iSpry does not do allergy testing or allergy shots. A physician decides any prescription. Spry does not.",
         flags=["Trouble breathing, wheezing that will not settle, or swelling of the lips, tongue, or throat is an emergency. Call 911.",
                "Hives with dizziness, vomiting, or trouble breathing after a food, sting, or medicine is an emergency. Call 911.",
                "Asthma that is getting worse needs care the same day."]),
    dict(slug="cold-sore-treatment-tennessee", topic="cold-sores", kicker="Cold sores",
         h1="Online cold sore treatment in Tennessee.",
         title="Online cold sore treatment in Tennessee",
         desc="Tingling or a cold sore on the lip. Adults physically in Tennessee start with Spry, then a physician reviews a $75 visit 24/7, including nights, weekends, and holidays. Most requests are reviewed within a few hours.",
         lede="If you get cold sores, you know the tingle that comes first. Adults who are physically in Tennessee can start with Spry, then your iSpry physician reviews the case.",
         body="Prescription antiviral medicine for cold sores tends to work best when it is started early, at the first tingle. If you get them often, ask about a plan to have on hand. A physician decides any prescription. Spry does not.",
         flags=["A sore on or near the eye, or eye pain or redness with a cold sore, needs in-person care today.",
                "Blisters spreading over a large area of skin, or a cold sore with a high fever, needs in-person care.",
                "A weakened immune system (for example chemotherapy or an organ transplant) needs your own doctor involved.",
                "A sore that has not healed in two weeks needs an exam."]),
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
    <p><a href="/uti-treatment-tennessee.html">UTI treatment</a> · <a href="/sore-throat-treatment-tennessee.html">Sore throat</a> · <a href="/sinus-infection-treatment-tennessee.html">Sinus infection</a> · <a href="/pink-eye-treatment-tennessee.html">Pink eye</a> · <a href="/allergy-treatment-tennessee.html">Allergies</a> · <a href="/medication-refill-tennessee.html">Medication refills</a></p>
    {city_links(slug)}
'''
    return head + "</head>\n" + HEADER + main + TRUST + "\n\n" + FOOTER

def ld_hashes(page):
    return ["'sha256-" + base64.b64encode(hashlib.sha256(m.encode()).digest()).decode() + "'"
            for m in re.findall(r'<script type="application/ld\+json">([\s\S]*?)</script>', page)]

COND_TEMPLATE = (PUB / "sinus-infection-treatment-tennessee.html").read_text()

def build_condition(c):
    url = f"https://ispry.ai/{c['slug']}.html"
    t = COND_TEMPLATE
    page_ld = {"@context": "https://schema.org", "@type": "MedicalWebPage", "name": c["title"], "url": url,
               "description": c["desc"],
               "publisher": {"@type": "MedicalBusiness", "openingHours": "Mo-Su 00:00-23:59", "name": "iSpry.ai",
                             "legalName": "iSpry", "telephone": "+1-731-415-0724", "url": "https://ispry.ai/",
                             "areaServed": {"@type": "State", "name": "Tennessee"}}}
    crumbs = {"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [
        {"@type": "ListItem", "position": 1, "name": "Home", "item": "https://ispry.ai/"},
        {"@type": "ListItem", "position": 2, "name": "Care in Tennessee", "item": "https://ispry.ai/care.html"},
        {"@type": "ListItem", "position": 3, "name": c["kicker"], "item": url}]}
    blocks = iter([page_ld, crumbs])
    t = re.sub(r'(<script type="application/ld\+json">\n).*?(\n</script>)',
               lambda m: m.group(1) + json.dumps(next(blocks)) + m.group(2), t, flags=re.S)
    t = t.replace("Online sinus infection treatment in Tennessee - iSpry.ai", e(c["title"]) + " - iSpry.ai")
    t = t.replace("https://ispry.ai/sinus-infection-treatment-tennessee.html", url)
    t = re.sub(r'(<meta (?:name|property)="(?:description|og:description|twitter:description)" content=")[^"]*(")',
               lambda m: m.group(1) + e(c["desc"]) + m.group(2), t)
    t = t.replace("/?topic=sinus#ask", f"/?topic={c['topic']}#ask")
    flags = "\n".join(f"      <li>{e(f)}</li>" for f in c["flags"])
    others = [(x["slug"], x["kicker"]) for x in CONDITIONS if x["slug"] != c["slug"]]
    links = " · ".join(f'<a href="/{s_}.html">{e(n)}</a>' for s_, n in others)
    main = f'''<main id="content">
  <article class="wrap doc">
    <p class="mono kicker">{e(c["kicker"])}</p>
    <h1>{e(c["h1"])}</h1>
    <p class="lede">{e(c["lede"])}</p>
    <p>A one-time visit is $75. Create an iSpry account first, then talk with Spry. Requests are reviewed 24/7, including nights, weekends, and holidays. Most requests are reviewed within a few hours. {e(c["body"])}</p>
    <p class="async-note">You describe the problem to Spry, your iSpry physician reviews the summary 24/7, and a video visit is used when the physician needs it — this is not a live waiting room.</p>
    <h2>When a chat is the wrong place</h2>
    <ul>
{flags}
      <li>Anything that feels like an emergency: call 911 or go to the nearest emergency room.</li>
      <li>iSpry does not see children, and you must be in Tennessee at the time of the visit.</li>
    </ul>
    <p>Call or text <a href="tel:+17314150724">(731) 415-0724</a>.</p>
    <p><a class="btn" href="/?topic={c["topic"]}#ask">Describe the symptoms</a></p>
    <p>{links} · <a href="/sinus-infection-treatment-tennessee.html">Sinus infection</a> · <a href="/uti-treatment-tennessee.html">UTI</a> · <a href="/care.html">All care</a></p>
'''
    start = t.index('<main id="content">')
    end = t.index('<aside class="trust-block"')
    return t[:start] + main + t[end:]

def main():
    pages = {}
    for c in CITIES:
        page = build(c)
        path = PUB / f"telehealth-{c['slug']}-tn.html"
        old = path.read_text() if path.exists() else ""
        path.write_text(page)
        pages[f"telehealth-{c['slug']}-tn"] = (page, old)
    for c in CONDITIONS:
        page = build_condition(c)
        path = PUB / f"{c['slug']}.html"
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
        new = ld_hashes(page)
        for oh in ld_hashes(old) if old else []:
            if oh not in new:
                vt = vt.replace(" " + oh, "")
        for h in new:
            if h not in vt:
                vt = vt.replace("script-src ", "script-src " + h + " ", 1)
        src = f'"source": "/{slug}",'
        if src not in vt:
            anchor = '    {\n      "source": "/telehealth-jackson-tn",'
            block = f'    {{\n      "source": "/{slug}",\n      "destination": "/{slug}.html",\n      "permanent": true\n    }},\n'
            vt = vt.replace(anchor, block + anchor, 1)
    json.loads(vt)
    vj.write_text(vt)

    # sitemap.xml
    sm = PUB / "sitemap.xml"
    st = sm.read_text()
    for slug in pages:
        loc = f"https://ispry.ai/{slug}.html"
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
    ct = re.sub(r'\n      <li><a href="/(?:' + "|".join(c["slug"] for c in CONDITIONS) + r')\.html">[^<]*</a></li>', "", ct)
    citems = "".join(f'\n      <li><a href="/{c["slug"]}.html">{e(c["title"])}</a></li>' for c in CONDITIONS)
    sl = '<li><a href="/sinus-infection-treatment-tennessee.html">Online sinus infection treatment in Tennessee</a></li>'
    ct = ct.replace(sl, sl + citems, 1)
    care.write_text(ct)
    print(f"built {len(pages)} pages")

if __name__ == "__main__":
    main()
