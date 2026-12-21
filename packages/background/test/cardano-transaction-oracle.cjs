const CSL = require("@emurgo/cardano-serialization-lib-nodejs");
function inspectSigned(cbor, accountIndex = 0) {
  const transaction = CSL.Transaction.from_bytes(Buffer.from(cbor, "hex"));
  const body = transaction.body();
  const hash = CSL.hash_transaction(body);
  const expectedKey = CSL.Bip32PrivateKey.from_bip39_entropy(
    Buffer.alloc(32),
    Buffer.alloc(0)
  )
    .derive(0x80000000 + 1852)
    .derive(0x80000000 + 1815)
    .derive(0x80000000 + accountIndex)
    .derive(0)
    .derive(0)
    .to_public()
    .to_raw_key();
  const witnesses = transaction.witness_set().vkeys();
  if (!witnesses || witnesses.len() !== 1)
    throw new Error("Expected one account witness");
  const witness = witnesses.get(0);
  if (
    Buffer.from(witness.vkey().public_key().as_bytes()).toString("hex") !==
    Buffer.from(expectedKey.as_bytes()).toString("hex")
  )
    throw new Error("Wrong account witness");
  if (!witness.vkey().public_key().verify(hash.to_bytes(), witness.signature()))
    throw new Error("Invalid Ed25519 witness");
  return {
    transaction,
    body,
    txId: Buffer.from(hash.to_bytes()).toString("hex"),
  };
}
module.exports = { inspectSigned };

// Independent CSL readout, kept separate from the production SDK parser.
function inspectSend(cbor, approval, accountIndex = 0) {
  const result = inspectSigned(cbor, accountIndex),
    { body, transaction } = result;
  const outputs = body.outputs();
  let total = 0n,
    recipient = false,
    assetTotal = 0n,
    recipientAsset = false;
  const assetId = "ff".repeat(28) + "aa",
    token = approval.summary.assets?.find((a) => a.assetId === assetId);
  for (let i = 0; i < outputs.len(); i++) {
    const output = outputs.get(i),
      coins = BigInt(output.amount().coin().to_str());
    total += coins;
    if (output.address().to_bech32() !== approval.summary.to)
      throw new Error("Unexpected output/change address");
    if (coins === BigInt(approval.summary.amount)) recipient = true;
    const assets = output.amount().multiasset();
    if (token) {
      if (assets?.len()) {
        if (assets.len() !== 1) throw new Error("Unexpected asset policy");
        const names = assets.get(
          CSL.ScriptHash.from_bytes(Buffer.from("ff".repeat(28), "hex"))
        );
        if (!names || names.len() !== 1)
          throw new Error("Unexpected asset name");
        const quantity = BigInt(
          names.get(CSL.AssetName.new(Buffer.from("aa", "hex"))).to_str()
        );
        assetTotal += quantity;
        if (
          coins === BigInt(approval.summary.amount) &&
          quantity === BigInt(token.amount)
        )
          recipientAsset = true;
      }
    } else if (assets?.len()) throw new Error("Unexpected native assets");
    if (output.address().network_id() !== 0)
      throw new Error("Wrong output network");
  }
  if (!recipient) throw new Error("Recipient amount missing");
  if (token && (assetTotal !== 10n || !recipientAsset))
    throw new Error("Native asset output/change conservation failure");
  if (total + BigInt(body.fee().to_str()) !== 50000000n)
    throw new Error("Output/change/fee conservation failure");
  if (body.fee().to_str() !== approval.summary.fee)
    throw new Error("Wrong fee");
  if (!body.ttl_bignum() || BigInt(body.ttl_bignum().to_str()) !== 121600n)
    throw new Error("Missing or stale TTL");
  const auxiliary = transaction.auxiliary_data();
  if (!auxiliary || !body.auxiliary_data_hash())
    throw new Error("Missing memo metadata");
  if (
    Buffer.from(CSL.hash_auxiliary_data(auxiliary).to_bytes()).toString(
      "hex"
    ) !== Buffer.from(body.auxiliary_data_hash().to_bytes()).toString("hex")
  )
    throw new Error("Metadata hash mismatch");
  const memo = auxiliary
    .metadata()
    .get(CSL.BigNum.from_str("674"))
    .as_map()
    .get(CSL.TransactionMetadatum.new_text("msg"))
    .as_list()
    .get(0)
    .as_text();
  if (memo !== approval.summary.memo) throw new Error("Wrong memo");
  return result;
}
module.exports.inspectSend = inspectSend;
