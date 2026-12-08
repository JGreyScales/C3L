# Full C3L in-memory PDF demonstration

This launcher runs the real C3L homepage, Module 1 sessions and Module 2 course lookups. Module 3
checks the course ID and archive status from Module 2, and checks local fixture assignments against
the active identity returned by Module 1. Assignments are development only. Membership writes in
Module 2 do not grant Module 3 access. An admin must be explicitly assigned in the instructor list.

## Prepare a disposable Windows copy

Run from the Step 219 worktree, with its dependencies installed. The copy includes tracked changes
and the new demo sources, and excludes local data. Use a fresh copy for every independent setup.

```powershell
$demo = Join-Path $env:TEMP ("c3l-full-pdf-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $demo | Out-Null
git archive --format=tar --output="$demo\source.tar" HEAD
if ($LASTEXITCODE -ne 0) { throw 'Could not export demo source.' }
tar -xf "$demo\source.tar" -C $demo
if ($LASTEXITCODE -ne 0) { throw 'Could not extract demo source.' }
git ls-files --cached --others --exclude-standard -- src/modules/03-content |
  ForEach-Object { Copy-Item -LiteralPath $_ -Destination (Join-Path $demo $_) }
$deps = (Resolve-Path node_modules).Path
New-Item -ItemType Junction -Path "$demo\node_modules" -Target $deps | Out-Null
Set-Location $demo
$env:NODE_ENV = 'development'
$env:C3L_CONTENT_LOCAL_C3L = '1'
$fixture = 'src/modules/03-content/.c3l-content-data'
New-Item -ItemType Directory -Force $fixture | Out-Null
'[]' | Set-Content -Encoding ascii "$fixture/local-course-assignments.json"
bun src/modules/03-content/content.local-c3l.server.ts
```

1. Open [C3L](http://localhost:3000/) in Edge. Use the [Module 1 register page](http://localhost:3000/01-identity-users/register)
   to create a disposable admin first, a disposable instructor, and a disposable student. Use
   separate Edge profiles for admin, instructor, student and anonymous tests. After registration,
   `GET /01-identity-users/api/me` returns that profile's ID. In the admin profile open
   [Module 1 Swagger](http://localhost:3000/01-identity-users/docs) and use **Try it out** to send
   `PUT /01-identity-users/api/users/{id}/role` with `{"role":"instructor"}` for the instructor ID.
   Sign that user in again on the [Module 1 login page](http://localhost:3000/01-identity-users/login).
2. In [Module 2](http://localhost:3000/02-courses), use the course creation form to create one
   designated course and a separate unassigned course. Read their actual IDs from
   [the course API](http://localhost:3000/02-courses/api/courses). Use the ID field, which is
   distinct from the course code.
3. Stop the setup server with Ctrl+C. Still in the disposable copy, enter only the disposable IDs
   in the fixture. Omit the unassigned course. Do not copy this file back to the Git worktree.

```powershell
$courseId = Read-Host 'Designated Module 2 course ID'
$instructorId = Read-Host 'Disposable instructor user ID'
$studentId = Read-Host 'Disposable student user ID'
$fixture = 'src/modules/03-content/.c3l-content-data'
New-Item -ItemType Directory -Force $fixture | Out-Null
ConvertTo-Json -Depth 4 -InputObject @(@{
  courseId = $courseId
  instructorUserIds = @($instructorId)
  studentUserIds = @($studentId)
}) | Set-Content -Encoding ascii "$fixture/local-course-assignments.json"
bun -e 'import { testPdf } from "./src/modules/03-content/material.pdf.test-fixture"; await Bun.write("demo.pdf", testPdf())'
```

## Launch and walk through in Edge

```powershell
$env:NODE_ENV = 'development'
$env:C3L_CONTENT_LOCAL_C3L = '1'
$env:C3L_CONTENT_FULL_PDF_DEMO = '1'
bun src/modules/03-content/content.local-c3l-pdf.server.ts
```

1. Open [C3L](http://localhost:3000/) using `localhost`. In the instructor profile, sign in through
   Module 1 again and verify the designated course in Module 2.
2. Open [Manage learning modules](http://localhost:3000/03-content/manage). Enter the course ID,
   choose **Load Modules**, add a module and use **Add Learning Unit**. In that module choose
   `demo.pdf`, then **Upload material**. Use a known benign test PDF with visible text if you
   want to show inline rendering. The generated test PDF is a valid blank page.
3. In the student profile, sign in through Module 1, open [Student Learning](http://localhost:3000/03-content/learn)
   and enter the same course ID. Before both **Publish** and **Make visible** are applied, the
   module is absent. Apply both changes as instructor and choose **Refresh Content** as student.
4. Choose **View PDF**. With Edge configured to display PDFs in the browser, it opens a PDF tab.
   Choose **Download PDF** and compare both files using
   `Get-FileHash -Algorithm SHA256 -Path .\demo.pdf, "$env:USERPROFILE\Downloads\demo.pdf"`
   in PowerShell, adjusting the download path if Edge renamed or relocated the file.
5. Copy the View or Download link into the anonymous profile and expect HTTP 401. Select the
   unassigned course as student and expect access denied. Hide or unpublish the original module
   as instructor. Refresh the student page and retry the old links. The listing disappears and
   the old links return HTTP 404. Use test-only screenshots and omit session or identity data.
6. Stop and restart the launcher with the same flags. Sign in again and verify that the course
   still exists but Module 3 starts empty. Previously downloaded copies stay on the client.

## Boundaries

- The dedicated server binds to `127.0.0.1:3000`, verifies Host and Origin, and rejects incompatible
  browser Fetch Metadata. Mutations require the exact Origin. HTTP clients can omit Fetch Metadata,
  so it does not replace session verification or course checks.
- All Module 3 metadata and PDF bytes share one guarded, in-memory connection. The standard C3L
  startup and the earlier local launcher do not accept PDF uploads. Legacy PDFs have no file
  retrieval fallback. DOC, DOCX, MP4 and WebM keep their upload behavior, using a new scratch
  directory. Their metadata vanishes on restart, and an abrupt process kill can leave scratch files.
- The Bun HTTP body cap is 20 MiB plus 64 KiB for multipart overhead. The 20 MiB file cap and basic
  PDF format checks still apply. These controls do not cap aggregate process memory or scan PDFs
  for malware. Module 1 and Module 2 retain their normal development data behavior in the copy.
- Production course authorization and Windows persistent SQLite trust remain unresolved. Keep this
  mode for disposable localhost demonstrations with benign test data.
