"""Part 4 #38 / 5 #28: two app windows editing settings. Different sections at once, then the same section one after
the other: after a reload, nothing either window changed may be lost."""
import sys, json
from playwright.sync_api import sync_playwright
import os
url = os.environ["ELURL"]   # the app's URL with its token, as a headless copy prints it
with sync_playwright() as p:
    b = p.chromium.launch(args=["--no-sandbox", "--disable-dev-shm-usage"])
    ctx = b.new_context()
    ctx.add_init_script("sessionStorage.setItem('el.booted','1'); try{localStorage.setItem('el.boot', JSON.stringify({mode:'off'}))}catch(e){}")
    A = ctx.new_page(); A.goto(url); B = ctx.new_page(); B.goto(url); A.wait_for_timeout(3000); B.wait_for_timeout(500)
    res = {}
    for r in range(20):  # different sections at the same moment
        A.evaluate(f"() => {{ App.sec('mining').drillA = {r}; App.saveSettings(); }}")
        B.evaluate(f"() => {{ App.sec('cargo').drillB = {r}; App.saveSettings(); }}")
    A.wait_for_timeout(1500)
    for r in range(10):  # the same section, one after the other, 300 ms apart
        A.evaluate(f"() => {{ App.sec('radio').drillA = {r}; App.saveSettings(); }}"); A.wait_for_timeout(700)
        B.evaluate(f"() => {{ App.sec('radio').drillB = {r}; App.saveSettings(); }}"); B.wait_for_timeout(700)
    A.wait_for_timeout(1500)
    C = ctx.new_page(); C.goto(url); C.wait_for_timeout(2500)
    got = C.evaluate("() => [App.sec('mining').drillA, App.sec('cargo').drillB, App.sec('radio').drillA, App.sec('radio').drillB]")
    b.close()
print("after reload (expect [19, 19, 9, 9]):", got)
