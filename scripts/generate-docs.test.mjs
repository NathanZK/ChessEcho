// Run with: node --test scripts/generate-docs.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseController,
  parseSchema,
  orderMigrations,
  indexTypes,
  collectDtos,
  parseExceptionHandlers,
  stripKotlinComments,
  cell,
} from './generate-docs.mjs';
import { rewriteLinks, headingAnchors, firstHeading } from './build-docs-site.mjs';

const controller = (body, header = '@RequestMapping("/api/things")') => `package x
@RestController
${header}
class ThingController(
    private val thingService: ThingService,
    private val other: com.example.OtherService? = null,
) {
${body}
    companion object {
        const val TOKEN = "X-Token"
    }
}
`;
const parse = (body, header) => parseController(controller(body, header), 'ThingController.kt');
const routes = (c) => c.endpoints.map((e) => `${e.method} ${e.path}`);

test('extracts endpoints, parameters and the principal binding from a controller', () => {
  const c = parse(`
    @GetMapping
    fun list(
        @RequestParam(defaultValue = "20") size: Int,
        @RequestHeader(name = TOKEN, required = false) token: String?,
        principal: AuthenticatedPrincipal,
    ): List<Map<String, Int>> = emptyList()

    @PostMapping("/{id}/run")
    fun run(
        @PathVariable id: java.util.UUID,
        @Valid @RequestBody request: RunRequest,
        @RequestAttribute(name = "p", required = false) principal: AuthenticatedPrincipal?,
    ): ResponseEntity<Unit> = TODO()
`);
  assert.deepEqual(c.dependencies, [
    { name: 'ThingService', via: 'constructor' },
    { name: 'OtherService', via: 'constructor' },
  ]);
  assert.deepEqual(routes(c), ['GET /api/things', 'POST /api/things/{id}/run']);
  assert.deepEqual(c.endpoints.map((e) => e.returns), ['List<Map<String, Int>>', 'ResponseEntity<Unit>']);
  const [size, token, principal] = c.endpoints[0].params;
  assert.deepEqual([size.kind, size.bound, size.defaultValue, size.optional], ['query', 'size', '20', true]);
  assert.deepEqual([token.kind, token.bound, token.optional], ['header', 'X-Token', true]);
  assert.deepEqual([principal.kind, principal.optional], ['session', false]);
  assert.deepEqual(c.endpoints[1].params.map((p) => [p.kind, p.type, p.optional]), [
    ['path', 'UUID', false],
    ['body', 'RunRequest', false],
    ['session', 'AuthenticatedPrincipal', true],
  ]);
});

test('emits one row per path for array mappings, including class-level ones', () => {
  const c = parse('    @GetMapping(value = ["/a", "/b"])\n    fun ab(): String = ""\n', '@RequestMapping(path = ["/v1", "/v2"])');
  assert.deepEqual(routes(c), ['GET /v1/a', 'GET /v1/b', 'GET /v2/a', 'GET /v2/b']);
});

test('reads value/path by name even when it is not the first argument', () => {
  const c = parse('    @GetMapping(produces = ["application/json"], value = ["/x"])\n    fun x(): String = ""\n');
  assert.deepEqual(routes(c), ['GET /api/things/x']);
});

test('throws file:line on paths it cannot resolve statically', () => {
  assert.throws(() => parse('    @GetMapping(SUB)\n    fun x(): String = ""\n'), /ThingController\.kt:\d+: unsupported value SUB/);
  assert.throws(() => parse('    @GetMapping("""/a""")\n    fun x(): String = ""\n'), /unsupported value """\/a"""/);
  assert.throws(() => parse('    @GetMapping("/$SUB")\n    fun x(): String = ""\n'), /unsupported value/);
  assert.throws(() => parse('', '@RequestMapping(BASE)'), /ThingController\.kt:3: unsupported value BASE/);
});

test('ignores mappings inside line and block comments', () => {
  const c = parse(`
    @GetMapping("/real") // @PostMapping("/ghost")
    fun real(): String = ""
    /* @DeleteMapping("/ghost")
       /* nested */ @PutMapping("/ghost") */
    val url = "http://not-a-comment" // @PatchMapping("/ghost")
`);
  assert.deepEqual(routes(c), ['GET /api/things/real']);
  assert.ok(stripKotlinComments('val u = "http://x" // c').includes('"http://x"'));
});

test('documents un-annotated, model attribute, multipart and framework parameters', () => {
  const c = parse(`
    @PostMapping("/upload")
    fun upload(
        filter: String,
        @ModelAttribute form: SearchForm,
        @RequestPart("file") file: MultipartFile,
        response: HttpServletResponse,
    ) {
    }
`);
  assert.deepEqual(c.endpoints[0].params.map((p) => [p.kind, p.name]), [
    ['unannotated', 'filter'],
    ['model', 'form'],
    ['part', 'file'],
    ['framework', 'response'],
  ]);
  assert.equal(c.endpoints[0].returns, 'Unit');
});

test('throws for expression-bodied handlers without a return type', () => {
  assert.throws(() => parse('    @GetMapping("/x")\n    fun x() = "inferred"\n'), /:\d+: expression-bodied handler 'x' needs an explicit return type/);
});

test('fails loudly on mapping layouts the generator would otherwise miss', () => {
  assert.equal(parseController('@RestControllerAdvice\nclass Handler', 'H.kt'), null);
  assert.throws(() => parseController('@Controller\nclass C {\n @GetMapping("/x") fun x(): Int = 1\n}', 'C.kt'), /C\.kt:3: request mapping outside/);
  assert.throws(() => parse('    @RequestMapping("/x")\n    fun x(): Int = 1\n'), /method-level @RequestMapping/);
});

test('includes field-injected controller dependencies', () => {
  const c = parse(`
    @Autowired(required = false)
    private var accounts: AccountOwnershipService? = null

    @Autowired
    lateinit var clock: java.time.Clock

    private lateinit var provider: ObjectProvider<EngineService>
`);
  assert.deepEqual(c.dependencies.filter((d) => d.via === 'field').map((d) => d.name), ['AccountOwnershipService', 'Clock', 'EngineService']);
});

test('collects DTO properties, enums and nested types reachable from endpoints', () => {
  const sources = [
    {
      file: 'dto/A.kt',
      source: `data class RunRequest(
        @field:NotBlank val name: String,
        @JsonProperty("kind_code") val kind: Kind? = null,
        @JsonIgnore val secret: String = "",
        val child: Child,
      )
      enum class Kind(val label: String) { FAST("f"), SLOW("s"); fun x() = 1 }
      data class Child(val n: Int)
      data class Unused(val z: Int)`,
    },
  ];
  const c = parse('    @PostMapping\n    fun run(@RequestBody r: RunRequest): ResponseEntity<Child> = TODO()\n');
  const dtos = collectDtos([c], indexTypes(sources));
  assert.deepEqual(dtos.map((d) => d.name), ['Child', 'Kind', 'RunRequest']);
  const run = dtos.find((d) => d.name === 'RunRequest');
  assert.deepEqual(run.fields.map((f) => [f.name, f.type, f.hasDefault]), [
    ['name', 'String', false],
    ['kind_code', 'Kind?', true],
    ['child', 'Child', false],
  ]);
  assert.deepEqual(run.fields[0].validation, ['@NotBlank']);
  assert.deepEqual(dtos.find((d) => d.name === 'Kind').values, ['FAST', 'SLOW']);
  const twice = [...sources, { file: 'dto/B.kt', source: 'data class Child(val m: Int)' }];
  assert.throws(() => collectDtos([c], indexTypes(twice)), /type Child is declared more than once/);
});

test('maps exception handlers to status and error code', () => {
  const rows = parseExceptionHandlers(
    `@RestControllerAdvice
class H {
    @ExceptionHandler(AException::class, BException::class)
    fun a(): ResponseEntity<ErrorResponse> = ResponseEntity.status(HttpStatus.CONFLICT).body(ErrorResponse(error = "A_CODE"))
    @ExceptionHandler(CException::class)
    fun c(): ResponseEntity<ErrorResponse> = ResponseEntity.badRequest().body(ErrorResponse(error = "C_CODE"))
    @ExceptionHandler(ResponseStatusException::class)
    fun r(ex: ResponseStatusException) = ResponseEntity.status(ex.statusCode).body(ErrorResponse(error = "R"))
}`,
    'H.kt',
  );
  assert.deepEqual(rows.map((r) => [r.exceptions.join(), r.status, r.error]), [
    ['AException,BException', 'CONFLICT', 'A_CODE'],
    ['CException', 'BAD_REQUEST', 'C_CODE'],
    ['ResponseStatusException', 'status carried by the exception', 'R'],
  ]);
  assert.throws(
    () => parseExceptionHandlers('@RestControllerAdvice\nclass H {\n  @ExceptionHandler(X::class)\n  fun x() = ResponseEntity.ok().build()\n}', 'H.kt'),
    /H\.kt:3: cannot determine the error code/,
  );
});

const schema = (...sqls) => parseSchema(sqls.map((sql, i) => ({ file: `V${i + 1}__m.sql`, sql })));

test('extracts tables, keys, constraints and indexes from SQL', () => {
  const { tables, indexes, others } = schema(`
    CREATE EXTENSION IF NOT EXISTS pgcrypto;
    CREATE TABLE parent (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), code VARCHAR(7) NOT NULL UNIQUE);
    -- a comment; with a semicolon
    CREATE TABLE child (
        parent_id UUID NOT NULL REFERENCES parent (id) ON DELETE CASCADE,
        slot      INT NOT NULL CHECK (slot >= 0),
        label     TEXT DEFAULT 'a,b' CHECK (label IS NOT NULL OR slot > 0),
        PRIMARY KEY (parent_id, slot),
        CONSTRAINT ck_label CHECK (label ~ '^[a-z]{1,3}$' OR label IS NULL)
    );
    CREATE UNIQUE INDEX uk_child_label ON child (lower(label)) WHERE label IS NOT NULL;
    CREATE FUNCTION f() RETURNS TRIGGER AS $$ BEGIN RETURN OLD; END; $$ LANGUAGE plpgsql;
  `);
  assert.deepEqual(tables.map((t) => t.name), ['parent', 'child']);
  const child = tables[1];
  assert.deepEqual(
    child.columns.map((c) => [c.name, c.type, c.nullable, c.primaryKey, c.defaultValue ?? null]),
    [
      ['parent_id', 'UUID', false, true, null],
      ['slot', 'INT', false, true, null],
      // NOT NULL inside the CHECK must not make the column NOT NULL.
      ['label', 'TEXT', true, false, "'a,b'"],
    ],
  );
  assert.deepEqual(child.constraints.map((c) => c.name ?? c.column ?? c.definition), ['slot', 'label', 'PRIMARY KEY (parent_id, slot)', 'ck_label']);
  assert.deepEqual(indexes, [{ name: 'uk_child_label', unique: true, table: 'child', definition: '(lower(label)) WHERE label IS NOT NULL' }]);
  assert.deepEqual(others.map((o) => o.name), ['pgcrypto', 'f']);
});

test('handles multi-clause ALTER, IF NOT EXISTS, nested defaults and FK targets', () => {
  const { tables } = schema(
    `CREATE TABLE parent (a INT, b INT, PRIMARY KEY (a, b));
     CREATE TABLE solo (id BIGINT PRIMARY KEY);
     CREATE TABLE child (
        id INT,
        at TIMESTAMPTZ NOT NULL DEFAULT (now() AT TIME ZONE 'utc'),
        score NUMERIC(5, 2) DEFAULT (1 + (2 * 3)) NOT NULL,
        solo_id BIGINT REFERENCES solo ON DELETE SET NULL,
        a INT, b INT,
        FOREIGN KEY (a, b) REFERENCES parent (a, b)
     );`,
    `ALTER TABLE child ADD COLUMN x INT NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS id INT, ADD COLUMN IF NOT EXISTS y TEXT;
     ALTER TABLE child DROP COLUMN score, ALTER COLUMN x DROP NOT NULL;`,
  );
  const child = tables.find((t) => t.name === 'child');
  const col = (n) => child.columns.find((c) => c.name === n);
  assert.equal(col('at').defaultValue, "(now() AT TIME ZONE 'utc')");
  assert.equal(col('at').nullable, false);
  assert.equal(col('score'), undefined);
  assert.deepEqual([col('x').nullable, col('x').defaultValue], [true, '0']);
  assert.ok(col('y'));
  assert.equal(child.columns.filter((c) => c.name === 'id').length, 1);
  assert.deepEqual(child.foreignKeys.map((f) => [f.columns.join(), f.table, f.refColumns.join(), f.onDelete ?? null]), [
    ['solo_id', 'solo', 'id', 'SET NULL'],
    ['a,b', 'parent', 'a,b', null],
  ]);
  assert.throws(() => schema('CREATE TABLE p (a INT, b INT, PRIMARY KEY (a, b));\nCREATE TABLE c (x INT REFERENCES p);'), /V1__m\.sql:2: .*differ in column count/);
  assert.throws(() => schema('CREATE TABLE c (x INT REFERENCES later);'), /needs later to be defined first/);
  assert.throws(() => schema('CREATE TABLE p (a INT);', '\n\nDROP VIEW v;'), /V2__m\.sql:3: unsupported statement/);
  assert.throws(() => schema('CREATE TABLE p (a INT);\nALTER TABLE p OWNER TO bob;'), /V1__m\.sql:2: unsupported ALTER TABLE clause/);
});

test('orders migrations the way Flyway applies them', () => {
  assert.deepEqual(orderMigrations(['R__views.sql', 'V10__c.sql', 'V2__b.sql', 'V1_1__a2.sql', 'V1__a.sql']), [
    'V1__a.sql',
    'V1_1__a2.sql',
    'V2__b.sql',
    'V10__c.sql',
    'R__views.sql',
  ]);
  assert.throws(() => orderMigrations(['notes.txt']), /not a Flyway versioned/);
});

test('rewrites links that leave the site, checks anchors and skips code', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-site-'));
  fs.mkdirSync(path.join(root, 'docs/architecture'), { recursive: true });
  fs.mkdirSync(path.join(root, 'backend'), { recursive: true });
  fs.mkdirSync(path.join(root, 'docs/archive'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs/architecture/a.md'), '# Top\n## Top\n## The `code` (part)\n');
  fs.writeFileSync(path.join(root, 'docs/archive/old.md'), '# Old\n');
  fs.writeFileSync(path.join(root, 'backend/App.kt'), '');
  fs.writeFileSync(path.join(root, 'backend/pic.png'), '');
  const md = [
    '# Here',
    '[sibling](a.md#top-1) [code](../../backend/App.kt#L3) [dir](../../backend/) [web](https://x.y) [gone](missing.md)',
    '[bad anchor](a.md#nope) [self](#here) [self bad](#there) [section](a.md#the-code-part) [archived](../archive/old.md)',
    '![pic](../../backend/pic.png) `[in code](nowhere.md)`',
    '```',
    '[in fence](nowhere.md)',
    '```',
  ].join('\n');
  const { text, broken } = rewriteLinks(md, 'docs/architecture/b.md', { root, sourceUrl: 'https://gh/o/r/blob/abc' });
  const lines = text.split('\n');
  assert.equal(
    lines[1],
    '[sibling](a.md#top-1) [code](https://gh/o/r/blob/abc/backend/App.kt#L3) [dir](https://gh/o/r/tree/abc/backend) [web](https://x.y) [gone](missing.md)',
  );
  assert.ok(lines[2].endsWith('[archived](https://gh/o/r/blob/abc/docs/archive/old.md)'));
  assert.equal(lines[3], '![pic](https://gh/o/r/raw/abc/backend/pic.png) `[in code](nowhere.md)`');
  assert.equal(lines[5], '[in fence](nowhere.md)');
  assert.deepEqual(broken, ['missing.md', 'a.md#nope (no heading for #nope)', '#there (no heading for #there)']);
});

test('computes GitHub heading anchors and page titles', () => {
  const md = '```\n# not a heading\n```\n# Intro: *Why* `x_y`?\n## Intro: Why x_y\n<a name="custom"></a>\n';
  assert.deepEqual([...headingAnchors(md)], ['intro-why-x_y', 'intro-why-x_y-1', 'custom']);
  assert.equal(firstHeading(md), 'Intro: Why x_y?');
});

test('table cells escape pipes, keep other backslashes, and reject a backslash before a pipe', () => {
  assert.equal(cell('a|b'), 'a\\|b');
  assert.equal(cell('\\d{4}'), '\\d{4}');
  assert.throws(() => cell('a\\|b'), /backslash before '\|'/);
});
