# A marketplace: buyers' assistants, sellers' listings

An invented marketplace for used workshop equipment. Anyone's assistant can search live listings; a signed-in buyer's assistant can ask a seller a question or request to buy at the seller's price.

```bash
npm install
npm run check     # checks every promise below against the running server
npm start         # http://localhost:3000/api/actions
```

| Checked | Why it matters |
|---|---|
| Sold listings are not offered | Agents see what can actually be bought |
| Asking a seller needs a signed-in buyer; the same question sent twice arrives once | No anonymous messages, no duplicates |
| Ten simultaneous tries of one request make one order | Concurrency never oversells |
| A second buyer is told the item is gone; a seller cannot buy their own listing | The marketplace's own rules hold for agents too |
| More than the marketplace allows an assistant at once is refused | Your limits apply before your code runs |

The question text goes to the seller by your own messaging; HereWide never records it.
