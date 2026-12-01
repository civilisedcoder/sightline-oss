import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { awsConfig, localAwsEndpoint } from "../endpoint";

describe("SIGHTLINE_AWS_ENDPOINT (local emulator override)", () => {
  it("is off by default", () => {
    assert.equal(localAwsEndpoint({}), undefined);
    assert.equal(localAwsEndpoint({ SIGHTLINE_AWS_ENDPOINT: "  " }), undefined);
  });
  it("accepts loopback origins only", () => {
    assert.equal(localAwsEndpoint({ SIGHTLINE_AWS_ENDPOINT: "http://localhost:4566" }), "http://localhost:4566");
    assert.equal(localAwsEndpoint({ SIGHTLINE_AWS_ENDPOINT: "http://127.0.0.1:4566/" }), "http://127.0.0.1:4566");
    assert.equal(localAwsEndpoint({ SIGHTLINE_AWS_ENDPOINT: "http://[::1]:4566" }), "http://[::1]:4566");
    for (const bad of ["https://s3.amazonaws.com", "http://localhost.evil.com:4566", "http://10.0.0.5:4566", "http://user:pw@localhost:4566", "http://localhost:4566/x", "ftp://localhost", "not a url", "http://host.docker.internal:4566", "http://floci:4566"])
      assert.throws(() => localAwsEndpoint({ SIGHTLINE_AWS_ENDPOINT: bad }), Error, bad);
  });
  it("accepts explicitly listed local container or cluster hosts", () => {
    const allow = { SIGHTLINE_AWS_ENDPOINT_ALLOW_HOSTS: "host.docker.internal,floci,floci.sightline.svc.cluster.local,172.17.0.1" };
    assert.equal(localAwsEndpoint({ ...allow, SIGHTLINE_AWS_ENDPOINT: "http://host.docker.internal:4566" }), "http://host.docker.internal:4566");
    assert.equal(localAwsEndpoint({ ...allow, SIGHTLINE_AWS_ENDPOINT: "http://floci:4566" }), "http://floci:4566");
    assert.equal(localAwsEndpoint({ ...allow, SIGHTLINE_AWS_ENDPOINT: "http://floci.sightline.svc.cluster.local:4566" }), "http://floci.sightline.svc.cluster.local:4566");
    assert.equal(localAwsEndpoint({ ...allow, SIGHTLINE_AWS_ENDPOINT: "http://172.17.0.1:4566" }), "http://172.17.0.1:4566");
    assert.throws(() => localAwsEndpoint({ ...allow, SIGHTLINE_AWS_ENDPOINT: "http://other:4566" }), /ALLOW_HOSTS|localhost/);
    assert.throws(() => localAwsEndpoint({ SIGHTLINE_AWS_ENDPOINT_ALLOW_HOSTS: "s3.amazonaws.com" }), /permitted local hostname/);
    assert.throws(() => localAwsEndpoint({ SIGHTLINE_AWS_ENDPOINT_ALLOW_HOSTS: "floci.example.com" }), /permitted local hostname/);
    assert.throws(
      () => localAwsEndpoint({ ...allow, SIGHTLINE_AWS_ENDPOINT: "http://host.docker.internal:4566", NODE_ENV: "production" }),
      /production/,
    );
    assert.equal(
      localAwsEndpoint({ ...allow, SIGHTLINE_AWS_ENDPOINT: "http://floci:4566", NODE_ENV: "production", SIGHTLINE_AWS_ENDPOINT_ALLOW_PROD: "1" }),
      "http://floci:4566",
    );
  });
  it("is refused in production unless explicitly allowed", () => {
    assert.throws(() => localAwsEndpoint({ SIGHTLINE_AWS_ENDPOINT: "http://localhost:4566", NODE_ENV: "production" }), /production/);
    assert.equal(localAwsEndpoint({ SIGHTLINE_AWS_ENDPOINT: "http://localhost:4566", NODE_ENV: "production", SIGHTLINE_AWS_ENDPOINT_ALLOW_PROD: "1" }), "http://localhost:4566");
  });
  it("awsConfig leaves configs untouched when unset", () => {
    const prev = process.env.SIGHTLINE_AWS_ENDPOINT;
    delete process.env.SIGHTLINE_AWS_ENDPOINT;
    try {
      assert.deepEqual(awsConfig({ region: "eu-west-2" }), { region: "eu-west-2" });
      process.env.SIGHTLINE_AWS_ENDPOINT = "http://localhost:4566";
      assert.deepEqual(awsConfig({ region: "eu-west-2" }), { region: "eu-west-2", endpoint: "http://localhost:4566", forcePathStyle: true });
    } finally {
      if (prev === undefined) delete process.env.SIGHTLINE_AWS_ENDPOINT;
      else process.env.SIGHTLINE_AWS_ENDPOINT = prev;
    }
  });
});
