# Prototype (fictional sample data)

`index.html` is a single-file, dependency-free prototype used to design and validate the matching
logic before porting it to the backend. Open it directly in a browser.

`engine-fixtures.test.cjs` runs 22 hand-labelled cases against the *actual* engine embedded in
`index.html` (it extracts and executes the inline script), so the fixtures can't drift from the code:

    node engine-fixtures.test.cjs
