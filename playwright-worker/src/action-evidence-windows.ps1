param([Parameter(Mandatory=$true)][ValidateSet('check','publish','check-record')][string]$Operation,
 [Parameter(Mandatory=$true)][string]$Directory,[string]$SourceName,[string]$DestinationName)
$ErrorActionPreference='Stop'
if(-not [IO.Path]::IsPathRooted($Directory)){throw 'ACTION_EVIDENCE_PATH'}
$p=[IO.Path]::GetFullPath($Directory)
$drive=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($p))
if($drive.DriveType -ne [IO.DriveType]::Fixed -or $drive.DriveFormat -ne 'NTFS'){throw 'ACTION_EVIDENCE_LOCAL_NTFS_REQUIRED'}
$identity=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$trusted=@($identity,'S-1-5-18','S-1-5-32-544')
function Assert-Custody([string]$Path,[bool]$DirectoryExpected){
 $item=Get-Item -LiteralPath $Path -Force
 if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.PSIsContainer -ne $DirectoryExpected){throw 'ACTION_EVIDENCE_CUSTODY'}
 $acl=Get-Acl -LiteralPath $Path
 if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted){throw 'ACTION_EVIDENCE_OWNER'}
 $writeMask=[int64]([Security.AccessControl.FileSystemRights]::WriteData -bor [Security.AccessControl.FileSystemRights]::AppendData -bor [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership -bor [Security.AccessControl.FileSystemRights]::WriteAttributes -bor [Security.AccessControl.FileSystemRights]::WriteExtendedAttributes)
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
  if($rule.AccessControlType -eq 'Allow' -and (([int64]$rule.FileSystemRights) -band $writeMask) -and $rule.IdentityReference.Value -notin $trusted){throw 'ACTION_EVIDENCE_ACL'}
 }
}
# Refuse reparse points in ancestor chain; private custody at destination.
for($q=[IO.DirectoryInfo]::new($p);$null -ne $q;$q=$q.Parent){
 if(($q.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $q.Exists){throw 'ACTION_EVIDENCE_ANCESTOR'}
}
Assert-Custody $p $true
if($Operation -eq 'check'){exit 0}
if($Operation -eq 'check-record'){
 if($SourceName -notmatch '^[a-f0-9-]{36}\.(intent|terminal)\.json$'){throw 'ACTION_EVIDENCE_FILENAME'}
 Assert-Custody (Join-Path $p $SourceName) $false
 exit 0
}
if($SourceName -notmatch '^\.[a-f0-9-]{36}\.tmp$' -or $DestinationName -notmatch '^[a-f0-9-]{36}\.(intent|terminal)\.json$'){throw 'ACTION_EVIDENCE_FILENAME'}
$src=Join-Path $p $SourceName;$dest=Join-Path $p $DestinationName
Assert-Custody $src $false
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class BrowserActionDurableMove {
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
 [return:MarshalAs(UnmanagedType.Bool)]
 public static extern bool MoveFileExW(string source,string destination,uint flags);
}
'@
# No REPLACE_EXISTING and no COPY_ALLOWED. Same-directory write-through move.
if(-not [BrowserActionDurableMove]::MoveFileExW($src,$dest,8)){throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())}
