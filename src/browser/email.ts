import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { z } from 'zod'

export const fillStates = [
  'FILLED',
  'ALREADY_FILLED',
  'OCCUPIED',
  'SKIPPED',
  'UNVERIFIED',
  'NOT_REQUESTED',
] as const
export type FillStatus = (typeof fillStates)[number]

// The command is fixed. Data travels on stdin, never in command-line arguments.
// Only the browser for the given executable and dedicated profile is considered.
// UI Automation targets the email control directly without keystrokes or clipboard access.
const command = String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$element=[System.Windows.Automation.AutomationElement]
$tree=[System.Windows.Automation.TreeScope]
$ctrl=[System.Windows.Automation.ControlType]
$value=[System.Windows.Automation.ValuePattern]
$docCondition=[System.Windows.Automation.PropertyCondition]::new($element::ControlTypeProperty,$ctrl::Document)
$editCondition=[System.Windows.Automation.PropertyCondition]::new($element::ControlTypeProperty,$ctrl::Edit)
$loginPattern='^https://www\.netflix\.com/(?:[a-z]{2}(?:-[a-z]{2})?/)?login/?(?:[?#].*)?$'
$labelPattern='^(?:email(?: address)?(?: or (?:mobile|phone)(?: phone)? number)?|\u0e2d\u0e35\u0e40\u0e21\u0e25(?:\u0e2b\u0e23\u0e37\u0e2d\u0e2b\u0e21\u0e32\u0e22\u0e40\u0e25\u0e02\u0e42\u0e17\u0e23\u0e28\u0e31\u0e1e\u0e17\u0e4c(?:\u0e21\u0e37\u0e2d\u0e16\u0e37\u0e2d)?)?)\s*[:*]?$'
function Set-LoginEmail {
  param([int]$WindowPid,[string]$Address)
  $win=(Get-Process -Id $WindowPid -ErrorAction Stop).MainWindowHandle
  if(!$win){return 'WAIT'}
  $root=$element::FromHandle($win)
  if($root.Current.ProcessId -ne $WindowPid -or $root.Current.ClassName -ne 'Chrome_WidgetWin_1'){return 'WAIT'}
  $documents=$root.FindAll($tree::Descendants,$docCondition)
  $logins=@($documents | Where-Object { !$_.Current.IsOffscreen -and $_.GetCurrentPropertyValue($value::ValueProperty) -match $loginPattern })
  if($logins.Count -ne 1){return 'WAIT'}
  $doc=$logins[0]
  $fields=@($doc.FindAll($tree::Descendants,$editCondition) | Where-Object {
    !$_.Current.IsPassword -and !$_.Current.IsOffscreen -and $_.Current.IsEnabled -and
    $_.Current.Name.Trim() -match $labelPattern -and $_.GetCurrentPropertyValue($element::IsValuePatternAvailableProperty)
  })
  if($fields.Count -ne 1){return 'WAIT'}
  $field=$fields[0]
  $documentsOnly=[System.Windows.Automation.TreeWalker]::new($docCondition)
  $nearest=$documentsOnly.GetParent($field)
  if(!$nearest -or ![System.Windows.Automation.Automation]::Compare($nearest,$doc)){return 'SKIPPED'}
  $outer=$documentsOnly.GetParent($doc)
  if($outer -and $outer.Current.ControlType -eq $ctrl::Document){return 'SKIPPED'}
  $edit=$field.GetCurrentPattern($value::Pattern)
  if($edit.Current.IsReadOnly){return 'WAIT'}
  if($edit.Current.Value -ceq $Address){return 'ALREADY_FILLED'}
  if($edit.Current.Value.Length -gt 0){return 'OCCUPIED'}
  if($doc.GetCurrentPropertyValue($value::ValueProperty) -notmatch $loginPattern -or
     $field.Current.IsPassword -or $field.Current.IsOffscreen -or $field.Current.Name.Trim() -notmatch $labelPattern){return 'SKIPPED'}
  if($edit.Current.Value.Length -gt 0){return 'OCCUPIED'}
  $edit.SetValue($Address)
  Start-Sleep -Milliseconds 350
  if($edit.Current.Value -ceq $Address){return 'FILLED'}
  return 'UNVERIFIED'
}
[Console]::InputEncoding=[System.Text.UTF8Encoding]::new($false)
$inputData=[Console]::In.ReadLine() | ConvertFrom-Json
$identifier=[System.IO.Path]::GetFileName($inputData.directory)
if($identifier -notmatch '^[a-f0-9-]{36}$'){throw 'Invalid profile'}
$argument='(?:^|\s)--user-data-dir='+[regex]::Escape($inputData.directory)+'(?=\s|$)'
$matchesForProfile=@(Get-CimInstance -ClassName Win32_Process -Filter "Name='chrome.exe' AND CommandLine LIKE '%$identifier%'" | Where-Object {
  $_.ExecutablePath -eq $inputData.executable -and
  $_.CommandLine -notlike '*--type=*' -and $_.CommandLine.Replace('"','') -match $argument
})
if($matchesForProfile.Count -ne 1){Write-Output 'SKIPPED';exit}
$deadline=[DateTime]::UtcNow.AddSeconds(11)
while([DateTime]::UtcNow -lt $deadline){
  try{$result=Set-LoginEmail -WindowPid $matchesForProfile[0].ProcessId -Address $inputData.email}
  catch{Write-Output 'UNVERIFIED';exit}
  if($result -ne 'WAIT'){Write-Output $result;exit}
  Start-Sleep -Milliseconds 400
}
Write-Output 'SKIPPED'
`

export function fillLoginEmail(
  executable: string,
  directory: string,
  email: string,
): Promise<FillStatus> {
  if (
    process.platform !== 'win32' ||
    !process.env.SystemRoot ||
    !z.email().max(254).safeParse(email).success
  )
    return Promise.resolve('SKIPPED')
  const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return new Promise<FillStatus>((resolve) => {
    const child = spawn(shell, ['-NoLogo', '-NonInteractive', '-NoProfile', '-Command', command], {
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 18000,
    })
    let output = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      output += chunk
    })
    child.once('error', () => resolve('SKIPPED'))
    child.stdin.on('error', () => resolve('SKIPPED'))
    child.once('close', (code) => {
      const status = fillStates.find((value) => value === output.trim())
      resolve(code === 0 && status ? status : 'UNVERIFIED')
    })
    child.stdin.end(JSON.stringify({ executable, directory, email }) + '\n')
  }).catch(() => 'UNVERIFIED' as const)
}
