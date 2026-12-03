import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {cleanup,fireEvent,render,screen,waitFor} from "@testing-library/react";
import {approvalPreviewType,canPreviewApprovalFile,prepareApprovalPreview} from "../src/lib/approval-file-preview.js";
const {fetchPreview,download}=vi.hoisted(()=>({fetchPreview:vi.fn(),download:vi.fn()}));
vi.mock("../src/lib/api.js",()=>({fetchFilePreview:fetchPreview,downloadFile:download,fetchImagePreview:vi.fn(),api:vi.fn(),fetchAvatarImage:vi.fn()}));
import ApprovalAttachments from "../src/components/ApprovalAttachments.jsx";

beforeEach(()=>{
  HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  HTMLDialogElement.prototype.close=function(){this.open=false;};
  URL.createObjectURL=vi.fn(()=>"blob:preview");
  URL.revokeObjectURL=vi.fn();
  fetchPreview.mockResolvedValue(new Blob(["Example text"]));
  download.mockResolvedValue(undefined);
});
afterEach(()=>{cleanup();vi.clearAllMocks();});
const saved=(name,id="file")=>({file:{id,originalName:name,sizeBytes:30}});
describe("approval attachment previews",()=>{
  it("allows only explicit safe formats and applies preview-only size limits",()=>{
    expect(approvalPreviewType("Report.DOCX").kind).toBe("word");
    expect(approvalPreviewType("unsafe.svg")).toBeNull();
    expect(approvalPreviewType("page.html")).toBeNull();
    expect(canPreviewApprovalFile({name:"report.pdf",sizeBytes:26*1024*1024})).toBe(false);
  });
  it("renders text as plain text and refuses invalid PDFs",async()=>{
    expect((await prepareApprovalPreview(new Blob(["<script>alert(1)</script>"]),"example.txt")).text).toBe("<script>alert(1)</script>");
    await expect(prepareApprovalPreview(new Blob(["<html>fake</html>"]),"bad.pdf")).rejects.toThrow(/valid PDF/);
  });
  it("previews a selected local file without uploading or making a server request",async()=>{
    const file=new File(["Local draft document"],"draft.txt",{type:"text/plain"});
    render(<ApprovalAttachments files={[file]} onRemove={vi.fn()}/>);
    fireEvent.click(screen.getByRole("button",{name:"Preview draft.txt"}));
    await screen.findByText("Local draft document");
    expect(fetchPreview).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button",{name:"Close preview"}));
    expect(screen.queryByText("Local draft document")).toBeNull();
  });
  it("loads saved files only on preview and preserves independent download",async()=>{
    render(<ApprovalAttachments items={[saved("report.txt"),saved("archive.zip","zip")]}/>);
    expect(fetchPreview).not.toHaveBeenCalled();
    expect(screen.queryByRole("button",{name:"Preview archive.zip"})).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"Preview report.txt"}));
    await screen.findByText("Example text");
    expect(fetchPreview).toHaveBeenCalledWith("file",expect.objectContaining({signal:expect.anything()}));
    fireEvent.click(screen.getByRole("button",{name:"Download original"}));
    await waitFor(()=>expect(download).toHaveBeenCalledWith("file","report.txt"));
  });
  it("uses the shared image zoom viewer and navigates images",async()=>{
    fetchPreview.mockResolvedValue(new Blob(["image bytes"]));
    render(<ApprovalAttachments items={[saved("first.png","one"),saved("second.jpg","two")]}/>);
    fireEvent.click(screen.getByRole("button",{name:"Preview first.png"}));
    const image=await screen.findByRole("img",{name:"first.png"});
    fireEvent.load(image);
    fireEvent.click(screen.getByRole("button",{name:"Zoom in"}));
    expect(screen.getByText("125%")).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:"Next file"}));
    await screen.findByRole("img",{name:"second.jpg"});
    expect(URL.revokeObjectURL).toHaveBeenCalled();
    expect(fetchPreview).toHaveBeenCalledTimes(2);
  });
});
